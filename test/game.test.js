import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dealHand,
  Game,
  GameError,
  resolveAttack,
  shiftTier,
  tierOfCount,
} from '../src/core/game.js';

function makeGame({ hands, firstAttacker = 'p1', config = {} }) {
  return new Game({
    id: 'g1',
    players: ['p1', 'p2'],
    hands,
    config: { firstAttacker, ...config },
  });
}

function startGame(options) {
  const game = makeGame(options);
  game.arrange('p1', game.states.p1.hand);
  game.arrange('p2', game.states.p2.hand);
  return game;
}

test('tierOfCount boundaries', () => {
  assert.equal(tierOfCount(0), 'none');
  assert.equal(tierOfCount(1), 'light');
  assert.equal(tierOfCount(2), 'light');
  assert.equal(tierOfCount(3), 'some');
  assert.equal(tierOfCount(5), 'some');
  assert.equal(tierOfCount(6), 'many');
  assert.equal(tierOfCount(12), 'many');
});

test('shiftTier clamps within range', () => {
  assert.equal(shiftTier('none', 1), 'light');
  assert.equal(shiftTier('many', -1), 'some');
  assert.equal(shiftTier('many', 1), 'many');
  assert.equal(shiftTier('none', -1), 'none');
});

test('resolveAttack takes prefix through first matching color inclusive', () => {
  const videoRow = [
    'blue', 'red', 'red', 'blue', 'blue', 'green', 'red',
    'yellow', 'yellow', 'red', 'yellow', 'yellow', 'yellow',
  ];
  const result = resolveAttack(videoRow, 'yellow');
  assert.equal(result.count, 8);
  assert.deepEqual(result.remaining, ['yellow', 'red', 'yellow', 'yellow', 'yellow']);

  assert.deepEqual(resolveAttack(['blue', 'red'], 'green'), { count: 0, remaining: ['blue', 'red'] });
  assert.deepEqual(resolveAttack(['red', 'blue'], 'red'), { count: 1, remaining: ['blue'] });
});

test('dealHand produces valid independent hands', () => {
  let seed = 123456789;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 200; i += 1) {
    const hand = dealHand({ rng, size: 15 });
    assert.equal(hand.length, 15);
    const counts = {};
    for (const color of hand) counts[color] = (counts[color] || 0) + 1;
    assert.ok(Object.keys(counts).length >= 2);
    for (const count of Object.values(counts)) assert.ok(count <= 20);
  }
});

test('arrange validates hand and starts game when both ready', () => {
  const game = makeGame({ hands: { p1: ['red', 'blue', 'green'], p2: ['blue', 'red', 'yellow'] } });
  assert.equal(game.phase, 'setup');
  assert.throws(() => game.arrange('p1', ['red', 'blue']), GameError);
  assert.throws(() => game.arrange('p1', ['red', 'red', 'yellow']), GameError);
  game.arrange('p1', ['green', 'blue', 'red']);
  assert.equal(game.phase, 'setup');
  game.arrange('p2', ['yellow', 'red', 'blue']);
  assert.equal(game.phase, 'playing');
  assert.equal(game.turn, 'p1');
  assert.deepEqual(game.states.p1.initialRow, ['green', 'blue', 'red']);
});

test('video example: attack previews 8 candies; defend commits removal and sound at once', () => {
  const p2Row = [
    'blue', 'red', 'red', 'blue', 'blue', 'green', 'red',
    'yellow', 'yellow', 'red', 'yellow', 'yellow', 'yellow',
  ];
  const game = makeGame({
    hands: { p1: ['red', 'blue', 'yellow', 'green'], p2: p2Row },
  });
  game.arrange('p1', game.states.p1.hand);
  game.arrange('p2', game.states.p2.hand);

  const result = game.attack('p1', 'yellow');
  assert.equal(result.over, false);
  assert.equal(result.trueCount, 8);
  assert.equal(result.trueTier, 'many');
  // 在防守方点击出声方式前，糖还没有真正被拿走（只用于预览）
  assert.equal(game.states.p2.row.length, 13);
  assert.equal(game.states.p2.lastTakenCount, 0);

  const attackerView = game.getSnapshot('p1');
  const defenderView = game.getSnapshot('p2');
  assert.equal(attackerView.pendingDefense, null);
  assert.equal(attackerView.waitingForDefense, true);
  assert.ok(!JSON.stringify(attackerView).includes('trueCount'));
  assert.equal(defenderView.pendingDefense.color, 'yellow');
  assert.equal(defenderView.pendingDefense.trueCount, 8);
  assert.equal(defenderView.pendingDefense.trueTier, 'many');
  assert.deepEqual(attackerView.opponent, { id: 'p2', ready: true });
  assert.ok(!('tokens' in attackerView.opponent));
  assert.ok(!JSON.stringify(attackerView).includes('"trick"'));
  assert.equal(defenderView.you.row.length, 13);

  assert.throws(() => game.attack('p1', 'red'), GameError);
  assert.throws(() => game.attack('p2', 'red'), GameError);
  assert.throws(() => game.defend('p1', { type: 'none' }), GameError);

  const defended = game.defend('p2', { type: 'none' });
  assert.equal(defended.over, false);
  assert.equal(defended.heard, 'many');
  assert.equal(game.turn, 'p2');
  assert.equal(game.pendingDefense, null);
  assert.equal(game.states.p2.row.length, 5);
  assert.equal(game.states.p2.lastTakenCount, 8);
  assert.equal(game.states.p2.tokens, 2);
  assert.equal(game.log.at(-1).trueCount, 8);
  assert.equal(game.log.at(-1).heard, 'many');

  const attackerAfter = game.getSnapshot('p1');
  assert.equal(attackerAfter.log.length, 1);
  assert.equal(attackerAfter.log[0].heard, 'many');
  assert.ok(!JSON.stringify(attackerAfter).includes('trueCount'));
});

test('absent color takes 0 and allows fake but not hide', () => {
  const game = startGame({ hands: { p1: ['red', 'blue'], p2: ['blue', 'green', 'yellow'] } });
  const result = game.attack('p1', 'red');
  assert.equal(result.trueCount, 0);
  assert.equal(result.trueTier, 'none');
  const defenderView = game.getSnapshot('p2');
  assert.equal(defenderView.pendingDefense.trueCount, 0);
  assert.equal(defenderView.pendingDefense.trueTier, 'none');
  assert.equal(defenderView.pendingDefense.options.hide.available, false);
  assert.equal(defenderView.pendingDefense.options.fake.available, true);
  assert.equal(defenderView.pendingDefense.options.cover.available, true);
  assert.throws(() => game.defend('p2', { type: 'hide' }), GameError);
  assert.equal(game.states.p2.row.length, 3);

  const res = game.defend('p2', { type: 'fake' });
  assert.equal(res.heard, 'light');
  assert.equal(game.states.p2.tokens, 1);
  assert.equal(game.states.p2.row.length, 3);
  assert.equal(game.states.p2.lastTakenCount, 0);
  assert.equal(game.turn, 'p2');
});

test('hide and fake shift one tier and consume one token', () => {
  const hands = {
    p1: ['red', 'blue', 'green', 'yellow'],
    p2: ['blue', 'red', 'yellow', 'green', 'orange', 'yellow'],
  };
  const game = startGame({ hands });
  const first = game.attack('p1', 'red');
  // p2 row: blue (1), red (2) -> light
  assert.equal(first.trueTier, 'light');
  const res = game.defend('p2', { type: 'hide' });
  assert.equal(res.heard, 'none');
  assert.equal(game.states.p2.tokens, 1);
  assert.deepEqual(game.states.p2.row, ['yellow', 'green', 'orange', 'yellow']);
  assert.equal(game.states.p2.lastTakenCount, 2);

  const second = game.attack('p2', 'blue');
  assert.equal(second.trueCount, 2);
  const res2 = game.defend('p1', { type: 'fake' });
  assert.equal(res2.heard, 'some');
  assert.equal(game.states.p1.tokens, 1);
  assert.deepEqual(game.states.p1.row, ['green', 'yellow']);
});

test('fake is unavailable on many; hide unavailable on none', () => {
  const game = startGame({
    hands: {
      p1: ['red', 'blue'],
      p2: ['blue', 'red', 'green', 'green', 'orange', 'yellow', 'yellow', 'green'],
    },
  });
  const result = game.attack('p1', 'yellow');
  assert.equal(result.trueCount, 6);
  assert.equal(result.trueTier, 'many');
  const opts = game.getSnapshot('p2').pendingDefense.options;
  assert.equal(opts.fake.available, false);
  assert.equal(opts.hide.available, true);
  assert.throws(() => game.defend('p2', { type: 'fake' }), GameError);
  const res = game.defend('p2', { type: 'hide' });
  assert.equal(res.heard, 'some');
  assert.equal(game.states.p2.tokens, 1);
  assert.deepEqual(game.states.p2.row, ['yellow', 'green']);
});

test('cover costs 2 tokens and can choose blurry or any tier', () => {
  const game = startGame({
    hands: { p1: ['red', 'blue'], p2: ['blue', 'red', 'yellow'] },
  });
  game.attack('p1', 'red');
  assert.equal(game.getSnapshot('p2').pendingDefense.trueCount, 2);
  const res = game.defend('p2', { type: 'cover', heard: 'blurry' });
  assert.equal(res.heard, 'blurry');
  assert.equal(game.states.p2.tokens, 0);
  assert.equal(game.states.p2.row.length, 1);
  assert.equal(game.states.p2.lastTakenCount, 2);
  assert.equal(game.getSnapshot('p1').log.at(-1).heard, 'blurry');
});

test('cover fails without enough tokens and does not remove candies', () => {
  const game = startGame({
    hands: {
      p1: ['red', 'blue', 'green', 'yellow'],
      p2: ['blue', 'red', 'yellow', 'green', 'yellow'],
    },
  });
  game.attack('p1', 'red');
  game.defend('p2', { type: 'hide' });
  assert.equal(game.states.p2.tokens, 1);

  game.attack('p2', 'blue');
  assert.equal(game.pendingDefense.trueCount, 2);
  game.defend('p1', { type: 'none' });

  game.attack('p1', 'green');
  assert.equal(game.pendingDefense.trueCount, 2);
  assert.equal(game.pendingDefense.trueTier, 'light');
  assert.equal(game.getSnapshot('p2').pendingDefense.options.cover.available, false);
  const rowBefore = [...game.states.p2.row];
  assert.throws(() => game.defend('p2', { type: 'cover', heard: 'none' }), GameError);
  assert.deepEqual(game.states.p2.row, rowBefore);
});

test('defending with last candies ends the game and reveals both rows', () => {
  const game = startGame({
    hands: { p1: ['red', 'blue'], p2: ['green', 'yellow'] },
  });
  const result = game.attack('p1', 'yellow');
  assert.equal(result.over, false);
  assert.equal(result.trueCount, 2);
  assert.equal(game.phase, 'playing');
  assert.equal(game.states.p2.row.length, 2);

  const defended = game.defend('p2', { type: 'none' });
  assert.equal(defended.over, true);
  assert.equal(game.phase, 'over');
  assert.equal(game.winner, 'p1');
  assert.equal(game.loser, 'p2');
  assert.equal(game.pendingDefense, null);
  assert.deepEqual(game.states.p2.row, []);
  assert.equal(game.states.p2.lastTakenCount, 2);
  assert.equal(game.log.at(-1).trueCount, 2);
  assert.equal(game.log.at(-1).trick, 'none');

  const winnerView = game.getSnapshot('p1');
  const loserView = game.getSnapshot('p2');
  assert.equal(winnerView.phase, 'over');
  assert.equal(winnerView.reveal.winner, 'p1');
  assert.deepEqual(winnerView.reveal.rows.p1.initialRow, ['red', 'blue']);
  assert.deepEqual(winnerView.reveal.rows.p2.initialRow, ['green', 'yellow']);
  assert.deepEqual(loserView.reveal.rows.p2.remaining, []);
  assert.ok(Array.isArray(winnerView.reveal.log));
  assert.equal(winnerView.reveal.log.length, 1);

  assert.throws(() => game.attack('p2', 'red'), GameError);
  assert.throws(() => game.defend('p2', { type: 'none' }), GameError);
});

test('snapshots never expose opponent hand, row, tokens or hidden trick data', () => {
  const game = startGame({
    hands: {
      p1: ['red', 'blue', 'green', 'yellow', 'orange'],
      p2: ['yellow', 'green', 'blue', 'red', 'yellow', 'orange', 'green', 'blue'],
    },
  });
  const p1View = JSON.stringify(game.getSnapshot('p1'));
  assert.ok(!p1View.includes('orange","green","blue'));
  const snap = game.getSnapshot('p1');
  assert.deepEqual(Object.keys(snap.opponent).sort(), ['id', 'ready']);
  assert.ok(!('tokens' in snap.opponent));
  assert.ok(!('row' in snap.opponent));
  assert.ok(!('hand' in snap.opponent));

  game.attack('p1', 'orange');
  const attackerDuring = JSON.stringify(game.getSnapshot('p1'));
  assert.ok(!attackerDuring.includes('trueCount'));
  assert.ok(!attackerDuring.includes('trueTier'));
  assert.ok(!attackerDuring.includes('trick'));
  assert.equal(game.states.p2.row.length, 8);

  const defenderSnap = game.getSnapshot('p2');
  assert.equal(defenderSnap.pendingDefense.trueCount, 6);
  assert.equal(defenderSnap.pendingDefense.trueTier, 'many');

  game.defend('p2', { type: 'hide' });
  const after = game.getSnapshot('p1');
  assert.ok(!JSON.stringify(after).includes('trueCount'));
  assert.ok(!JSON.stringify(after).includes('trick'));
  assert.equal(after.log.length, 1);
  assert.equal(after.log[0].heard, 'some');
  assert.equal(after.opponent.ready, true);
  assert.equal(game.states.p2.lastTakenCount, 6);
  assert.equal(game.states.p2.row.length, 2);
});
