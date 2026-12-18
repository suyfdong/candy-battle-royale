import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createAppServer } from '../src/server/server.js';
import { COLORS } from '../src/core/config.js';

class Client {
  constructor(port) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    this.queue = [];
    this.waiters = [];
    this.latestState = null;
    this.ws.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (msg.type === 'state') this.latestState = msg;
      this.queue.push(msg);
      for (const waiter of [...this.waiters]) {
        if (waiter.tryMatch()) {
          this.waiters = this.waiters.filter((w) => w !== waiter);
        }
      }
    });
  }

  open() {
    return new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
  }

  send(obj) {
    this.ws.send(JSON.stringify(obj));
  }

  drain() {
    this.queue.length = 0;
  }

  waitFor(predicate, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      let timer;
      const waiter = {
        tryMatch: () => {
          const idx = this.queue.findIndex(predicate);
          if (idx === -1) return false;
          const [msg] = this.queue.splice(idx, 1);
          clearTimeout(timer);
          resolve(msg);
          return true;
        },
      };
      timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        const summary = this.queue
          .map((m) => `${m.type}${m.game ? `:${m.game.phase}` : ''}${m.message ? `:${m.message}` : ''}`)
          .join(', ');
        reject(new Error(`timeout waiting for message; queue=[${summary}]`));
      }, timeoutMs);
      this.waiters.push(waiter);
      if (waiter.tryMatch()) {
        this.waiters = this.waiters.filter((w) => w !== waiter);
      }
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

const isPostAttackState = (m) =>
  m.type === 'state' &&
  m.game &&
  (m.game.phase === 'over' ||
    (m.game.phase === 'playing' && (m.game.pendingDefense || m.game.waitingForDefense)));

const isPostDefendState = (m) =>
  m.type === 'state' &&
  m.game &&
  (m.game.phase === 'over' ||
    (m.game.phase === 'playing' && !m.game.pendingDefense && !m.game.waitingForDefense));

test('two clients create, join, play a full game, rematch and reconnect', async () => {
  const app = createAppServer({
    port: 0,
    host: '127.0.0.1',
    config: { firstAttacker: 'p1', handSize: 8 },
  });
  const port = await app.listen();
  const clients = [];
  try {
    const a = new Client(port);
    clients.push(a);
    await a.open();
    a.send({ type: 'create' });

    const sessionA = await a.waitFor((m) => m.type === 'session');
    assert.equal(sessionA.playerId, 'p1');
    const waitingState = await a.waitFor((m) => m.type === 'state' && m.roomId === sessionA.roomId);
    assert.equal(waitingState.game, null);
    assert.equal(waitingState.opponentConnected, false);

    const b = new Client(port);
    clients.push(b);
    await b.open();
    b.send({ type: 'join', roomId: sessionA.roomId });
    const sessionB = await b.waitFor((m) => m.type === 'session');
    assert.equal(sessionB.playerId, 'p2');

    const setupA = await a.waitFor((m) => m.type === 'state' && m.game?.phase === 'setup');
    const setupB = await b.waitFor((m) => m.type === 'state' && m.game?.phase === 'setup');
    assert.equal(setupA.game.you.id, 'p1');
    assert.equal(setupB.game.you.id, 'p2');
    assert.equal(setupA.game.you.row.length, 8);
    assert.equal(setupB.game.you.row.length, 8);
    assert.deepEqual(Object.keys(setupA.game.opponent).sort(), ['id', 'ready']);
    assert.equal(setupA.game.opponent.row, undefined);
    assert.ok(!JSON.stringify(setupA.game).includes('"trueCount"'));
    assert.equal(setupA.game.you.tokens, 2);
    assert.ok(!('tokens' in setupA.game.opponent));
    assert.equal(setupA.game.bag.red, 20);

    const c = new Client(port);
    clients.push(c);
    await c.open();
    c.send({ type: 'join', roomId: sessionA.roomId });
    const fullErr = await c.waitFor((m) => m.type === 'error');
    assert.equal(fullErr.code, 'ROOM_FULL');

    a.send({ type: 'arrange', order: setupA.game.you.hand });
    b.send({ type: 'arrange', order: setupB.game.you.hand });
    let stateA = await a.waitFor((m) => m.type === 'state' && m.game?.phase === 'playing');
    let stateB = await b.waitFor((m) => m.type === 'state' && m.game?.phase === 'playing');
    assert.equal(stateA.game.turn, 'p1');

    let concluded = false;
    let completedTurns = 0;
    const remainingRows = {
      p1: [...setupA.game.you.hand],
      p2: [...setupB.game.you.hand],
    };

    for (let step = 0; step < 40 && !concluded; step += 1) {
      const activeSlot = stateA.game.turn;
      const active = activeSlot === stateA.game.you.id ? a : b;
      const defender = active === a ? b : a;
      const defenderSlot = activeSlot === 'p1' ? 'p2' : 'p1';
      const color = remainingRows[defenderSlot][0];
      remainingRows[defenderSlot] = remainingRows[defenderSlot].slice(1);

      a.drain();
      b.drain();
      active.send({ type: 'attack', color });

      const afterA = await a.waitFor(isPostAttackState);
      const afterB = await b.waitFor(isPostAttackState);
      stateA = afterA;
      stateB = afterB;

      assert.equal(stateA.game.turn, stateB.game.turn);
      if (stateA.game.phase === 'over') {
        assert.equal(stateB.game.phase, 'over');
        concluded = true;
        break;
      }

      const attackerSnap = active === a ? stateA : stateB;
      const defenderSnap = defender === a ? stateA : stateB;
      assert.equal(attackerSnap.game.pendingDefense, null);
      assert.equal(attackerSnap.game.waitingForDefense, true);
      assert.ok(defenderSnap.game.pendingDefense);
      assert.equal(defenderSnap.game.pendingDefense.color, color);
      assert.equal(defenderSnap.game.pendingDefense.trueCount, 1);
      assert.equal(defenderSnap.game.you.row.length, remainingRows[defenderSlot].length + 1);
      assert.ok(!JSON.stringify(attackerSnap.game).includes('trueCount'));
      assert.ok(!JSON.stringify(attackerSnap.game).includes('trueTier'));
      assert.ok(!JSON.stringify(attackerSnap.game).includes('trick'));

      a.drain();
      b.drain();
      defender.send({ type: 'defend', trick: { type: 'none' } });
      const sound = await active.waitFor((m) => m.type === 'sound');
      assert.ok(['none', 'light', 'some', 'many'].includes(sound.heard));

      const nextA = await a.waitFor(isPostDefendState);
      const nextB = await b.waitFor(isPostDefendState);
      stateA = nextA;
      stateB = nextB;

      if (stateA.game.phase === 'over') {
        assert.equal(stateB.game.phase, 'over');
        concluded = true;
        break;
      }

      completedTurns += 1;
      const attackerNext = active === a ? stateA : stateB;
      const defenderNext = defender === a ? stateA : stateB;
      assert.equal(defenderNext.game.you.lastTakenCount, 1);
      assert.equal(defenderNext.game.you.row.length, remainingRows[defenderSlot].length);
      assert.ok(!JSON.stringify(attackerNext.game.log).includes('trueCount'));
      assert.ok(!JSON.stringify(attackerNext.game.log).includes('trick'));
    }

    assert.ok(concluded, 'game should finish within 40 attacks');
    assert.equal(completedTurns, 14);
    assert.equal(stateA.game.phase, 'over');
    assert.ok(stateA.game.reveal);
    assert.ok(stateB.game.reveal);

    const winnerSlot = stateA.game.reveal.winner;
    assert.ok(['p1', 'p2'].includes(winnerSlot));
    assert.equal(stateA.scores[winnerSlot], 1);
    assert.equal(stateB.scores[winnerSlot], 1);
    assert.equal(stateA.game.reveal.rows.p1.initialRow.length, 8);
    assert.equal(stateA.game.reveal.rows.p2.initialRow.length, 8);
    const loserSlot = stateA.game.reveal.loser;
    assert.equal(stateA.game.reveal.rows[loserSlot].remaining.length, 0);
    assert.ok(Array.isArray(stateA.game.reveal.log));
    assert.ok(stateA.game.reveal.log.length >= 1);

    a.drain();
    b.drain();
    a.send({ type: 'rematch' });
    const rematchA = await a.waitFor((m) => m.type === 'state' && m.rematchYou === true);
    assert.equal(rematchA.rematchOpponent, false);
    const rematchB = await b.waitFor((m) => m.type === 'state' && m.rematchOpponent === true);
    assert.equal(rematchB.rematchYou, false);
    b.send({ type: 'rematch' });

    const newSetupA = await a.waitFor((m) => m.type === 'state' && m.game?.phase === 'setup' && m.gameNo === 2);
    const newSetupB = await b.waitFor((m) => m.type === 'state' && m.game?.phase === 'setup' && m.gameNo === 2);
    assert.deepEqual(newSetupA.scores, stateA.scores);
    assert.equal(newSetupA.game.you.tokens, 2);
    assert.equal(newSetupB.game.you.tokens, 2);
    assert.equal(newSetupA.game.you.ready, false);

    a.close();
    const disconnectedB = await b.waitFor((m) => m.type === 'state' && m.opponentConnected === false);
    assert.equal(disconnectedB.opponentConnected, false);

    const a2 = new Client(port);
    clients.push(a2);
    await a2.open();
    a2.send({ type: 'join', roomId: sessionA.roomId, token: sessionA.token });
    const sessionA2 = await a2.waitFor((m) => m.type === 'session');
    assert.equal(sessionA2.playerId, 'p1');
    const stateA2 = await a2.waitFor((m) => m.type === 'state' && m.game?.phase === 'setup');
    assert.equal(stateA2.game.you.id, 'p1');
    assert.deepEqual(stateA2.scores, stateA.scores);
  } finally {
    for (const client of clients) client.close();
    await app.close();
  }
});


const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('solo mode plays against a bot, tracks score and supports rematch', async () => {
  const app = createAppServer({
    port: 0,
    host: '127.0.0.1',
    config: { handSize: 6 },
    botDelay: 5,
  });
  const port = await app.listen();
  const client = new Client(port);
  try {
    await client.open();
    client.send({ type: 'create', solo: true });

    const session = await client.waitFor((m) => m.type === 'session');
    assert.equal(session.playerId, 'p1');
    const setup = await client.waitFor((m) => m.type === 'state' && m.game?.phase === 'setup');
    assert.equal(setup.solo, true);
    assert.equal(setup.opponentIsBot, true);
    assert.equal(setup.game.opponent.id, 'p2');
    const botReady = await client.waitFor(
      (m) => m.type === 'state' && m.game?.phase === 'setup' && m.game.opponent.ready === true,
    );
    assert.equal(botReady.game.you.ready, false);

    client.send({ type: 'arrange', order: botReady.game.you.hand });
    const playing = await client.waitFor((m) => m.type === 'state' && m.game?.phase === 'playing');
    assert.equal(playing.game.you.id, 'p1');

    let lastKey = '';
    let steps = 0;
    for (let i = 0; i < 600; i += 1) {
      steps = i;
      await sleep(5);
      const st = client.latestState;
      if (!st?.game) continue;
      if (st.game.phase === 'over') break;
      if (st.game.phase !== 'playing') continue;
      const g = st.game;
      if (g.pendingDefense) {
        const key = `d:${g.log.length}:${g.pendingDefense.trueCount}:${g.you.tokens}`;
        if (key !== lastKey) {
          lastKey = key;
          client.send({ type: 'defend', trick: { type: 'none' } });
        }
      } else if (g.turn === 'p1' && !g.waitingForDefense) {
        const key = `a:${g.log.length}:${g.you.row.length}`;
        if (key !== lastKey) {
          lastKey = key;
          client.send({ type: 'attack', color: COLORS[i % COLORS.length].id });
        }
      }
    }
    assert.ok(steps < 599, 'solo game should finish');
    const overState = client.latestState;
    assert.equal(overState.game.phase, 'over');
    assert.equal(overState.solo, true);
    assert.equal(overState.opponentIsBot, true);
    const winner = overState.game.reveal.winner;
    assert.equal(overState.scores[winner], 1);

    client.send({ type: 'rematch' });
    let rematchState = null;
    for (let i = 0; i < 400; i += 1) {
      await sleep(5);
      const st = client.latestState;
      if (st?.gameNo === 2 && st.game?.phase === 'setup') {
        rematchState = st;
        break;
      }
    }
    assert.ok(rematchState, 'bot should auto-confirm rematch');
    assert.equal(rematchState.scores[winner], 1);
    assert.equal(rematchState.game.you.tokens, 2);
  } finally {
    client.close();
    await app.close();
  }
});
