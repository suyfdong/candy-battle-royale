import { Game, GameError } from '../src/core/game.js';
import { DEFAULT_CONFIG, COLOR_IDS } from '../src/core/config.js';

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function makeRoomCode() {
  let code = '';
  for (let i = 0; i < 4; i += 1) {
    code += ROOM_CODE_ALPHABET[Math.floor(Math.random() * ROOM_CODE_ALPHABET.length)];
  }
  return code;
}

function makeToken() {
  return crypto.randomUUID();
}

function send(ws, payload) {
  if (!ws) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    // socket closed
  }
}

export class RoomHub {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.rooms = new Map();
    this.gameConfig = {
      ...DEFAULT_CONFIG,
      bag: { ...DEFAULT_CONFIG.bag },
      tierThresholds: { ...DEFAULT_CONFIG.tierThresholds },
    };
    this.botDelay = 550;
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket', { status: 426 });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();
    server.session = null;
    server.addEventListener('message', (event) => {
      this.handleMessage(server, event.data);
    });
    server.addEventListener('close', () => {
      const session = server.session;
      if (!session) return;
      const { room, slotId } = session;
      const slot = room.slots[slotId];
      if (slot && slot.ws === server) {
        slot.ws = null;
        slot.connected = false;
        this.broadcastState(room);
      }
    });
    server.addEventListener('error', () => {});
    return new Response(null, { status: 101, webSocket: client });
  }

  log(...args) {
    console.log(...args);
  }

  createRoom() {
    let id;
    do {
      id = makeRoomCode();
    } while (this.rooms.has(id));
    const room = {
      id,
      slots: { p1: null, p2: null },
      scores: { p1: 0, p2: 0 },
      game: null,
      gameNo: 0,
      rematchVotes: new Set(),
    };
    this.rooms.set(id, room);
    return room;
  }

  startNewGame(room) {
    room.gameNo += 1;
    room.rematchVotes.clear();
    room.game = new Game({
      id: `g${room.gameNo}`,
      players: ['p1', 'p2'],
      rng: Math.random,
      config: this.gameConfig,
    });
  }

  buildState(room, slotId) {
    const opponentId = slotId === 'p1' ? 'p2' : 'p1';
    const me = room.slots[slotId];
    const opponent = room.slots[opponentId];
    return {
      type: 'state',
      roomId: room.id,
      gameNo: room.gameNo,
      you: {
        slot: slotId,
        connected: Boolean(me?.connected),
      },
      opponentConnected: Boolean(opponent?.connected),
      opponentJoined: Boolean(opponent),
      opponentIsBot: Boolean(opponent?.isBot),
      solo: Boolean(room.solo),
      scores: { ...room.scores },
      game: room.game ? room.game.getSnapshot(slotId) : null,
      rematchYou: room.rematchVotes.has(slotId),
      rematchOpponent: room.rematchVotes.has(opponentId),
    };
  }

  broadcastState(room) {
    for (const slotId of ['p1', 'p2']) {
      const slot = room.slots[slotId];
      if (slot?.ws) send(slot.ws, this.buildState(room, slotId));
    }
  }

  attachSlot(room, slotId, ws, token) {
    if (room.slots[slotId]?.ws && room.slots[slotId].ws !== ws) {
      try {
        room.slots[slotId].ws.close(4000, 'replaced');
      } catch {
        // ignore
      }
    }
    room.slots[slotId] = { id: slotId, token, ws, connected: true };
    ws.session = { room, slotId };
    send(ws, {
      type: 'session',
      roomId: room.id,
      playerId: slotId,
      token,
    });
    this.broadcastState(room);
  }

  doArrange(room, slotId, order) {
    room.game.arrange(slotId, order);
    this.broadcastState(room);
    this.scheduleBot(room);
  }

  doAttack(room, slotId, color) {
    const result = room.game.attack(slotId, color);
    if (result.over) room.scores[room.game.winner] += 1;
    this.broadcastState(room);
    this.scheduleBot(room);
    return result;
  }

  doDefend(room, slotId, trick) {
    const result = room.game.defend(slotId, trick);
    if (result.over) room.scores[room.game.winner] += 1;
    const attackerSlot = room.slots[result.attackerId];
    if (attackerSlot?.ws) {
      send(attackerSlot.ws, {
        type: 'sound',
        heard: result.heard,
        turn: result.entry.turn,
        color: result.entry.color,
      });
    }
    this.broadcastState(room);
    this.scheduleBot(room);
    return result;
  }

  doRematch(room, slotId) {
    if (!room.game || room.game.phase !== 'over') {
      throw new GameError('本局还没结束');
    }
    room.rematchVotes.add(slotId);
    if (room.rematchVotes.size === 2) this.startNewGame(room);
    this.broadcastState(room);
    this.scheduleBot(room);
  }

  shuffleColors(colors) {
    const arr = [...colors];
    for (let i = arr.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  chooseBotColor(game) {
    const lastHeard = {};
    for (const entry of game.log) {
      if (entry.attackerId === 'p2') lastHeard[entry.color] = entry.heard;
    }
    const candidates = COLOR_IDS.filter((id) => lastHeard[id] !== 'none');
    const pool = candidates.length ? candidates : COLOR_IDS;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  chooseBotTrick(game) {
    const snap = game.getSnapshot('p2');
    const pd = snap.pendingDefense;
    if (!pd) return { type: 'none' };
    const opts = pd.options;
    const actions = [{ type: 'none', weight: 0.55 }];
    if (opts.hide.available) actions.push({ type: 'hide', weight: 0.2 });
    if (opts.fake.available) actions.push({ type: 'fake', weight: 0.1 });
    if (opts.cover.available) {
      actions.push({
        type: 'cover',
        weight: 0.15,
        heard: opts.cover.heardOptions[Math.floor(Math.random() * opts.cover.heardOptions.length)],
      });
    }
    const total = actions.reduce((sum, a) => sum + a.weight, 0);
    let roll = Math.random() * total;
    for (const action of actions) {
      roll -= action.weight;
      if (roll <= 0) {
        return action.type === 'cover' ? { type: 'cover', heard: action.heard } : { type: action.type };
      }
    }
    return { type: 'none' };
  }

  scheduleBot(room) {
    if (!room.solo || !room.game) return;
    if (room.botTimer) return;
    const game = room.game;
    let action = null;

    if (game.phase === 'setup') {
      if (!game.states.p2.ready) {
        action = () => this.doArrange(room, 'p2', this.shuffleColors(game.states.p2.hand));
      }
    } else if (game.phase === 'playing') {
      if (game.pendingDefense && game.pendingDefense.defenderId === 'p2') {
        action = () => this.doDefend(room, 'p2', this.chooseBotTrick(game));
      } else if (game.turn === 'p2' && !game.pendingDefense) {
        action = () => this.doAttack(room, 'p2', this.chooseBotColor(game));
      }
    } else if (game.phase === 'over') {
      if (room.rematchVotes.has('p1') && !room.rematchVotes.has('p2')) {
        action = () => this.doRematch(room, 'p2');
      }
    }

    if (!action) return;
    room.botTimer = setTimeout(() => {
      room.botTimer = null;
      if (room.game !== game) return;
      try {
        action();
      } catch (error) {
        this.log('bot action failed', error);
        this.broadcastState(room);
      }
    }, this.botDelay);
  }

  handleMessage(ws, raw) {
    let msg;
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw));
    } catch {
      send(ws, { type: 'error', code: 'BAD_MESSAGE', message: '消息格式错误' });
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    try {
      if (msg.type === 'create') {
        if (ws.session) throw new GameError('已在房间中');
        const room = this.createRoom();
        const token = makeToken();
        if (msg.solo) {
          room.solo = true;
          room.slots.p2 = { id: 'p2', token: null, ws: null, connected: true, isBot: true };
        }
        this.attachSlot(room, 'p1', ws, token);
        if (msg.solo) {
          this.startNewGame(room);
          this.broadcastState(room);
          this.scheduleBot(room);
        }
        return;
      }

      if (msg.type === 'join') {
        const roomId = String(msg.roomId || '').trim().toUpperCase();
        const room = this.rooms.get(roomId);
        if (!room) throw new GameError('房间不存在', 'ROOM_NOT_FOUND');

        if (msg.token) {
          for (const slotId of ['p1', 'p2']) {
            if (room.slots[slotId]?.token === msg.token) {
              this.attachSlot(room, slotId, ws, msg.token);
              return;
            }
          }
        }

        if (ws.session) throw new GameError('已在房间中');
        if (room.slots.p2) throw new GameError('房间已满', 'ROOM_FULL');
        if (!room.slots.p1) throw new GameError('房间已失效', 'ROOM_NOT_FOUND');
        const token = makeToken();
        this.attachSlot(room, 'p2', ws, token);
        this.startNewGame(room);
        this.broadcastState(room);
        return;
      }

      const session = ws.session;
      if (!session) throw new GameError('尚未进入房间');
      const { room, slotId } = session;

      if (msg.type === 'arrange') {
        if (!room.game) throw new GameError('游戏尚未开始');
        this.doArrange(room, slotId, msg.order);
        return;
      }

      if (msg.type === 'attack') {
        if (!room.game) throw new GameError('游戏尚未开始');
        this.doAttack(room, slotId, msg.color);
        return;
      }

      if (msg.type === 'defend') {
        if (!room.game) throw new GameError('游戏尚未开始');
        this.doDefend(room, slotId, msg.trick);
        return;
      }

      if (msg.type === 'rematch') {
        this.doRematch(room, slotId);
        return;
      }

      if (msg.type === 'ping') {
        send(ws, { type: 'pong' });
        return;
      }

      throw new GameError('未知消息类型');
    } catch (error) {
      if (error instanceof GameError) {
        send(ws, { type: 'error', code: error.code, message: error.message });
      } else {
        this.log('unhandled error', error);
        send(ws, { type: 'error', code: 'SERVER_ERROR', message: '服务器出错了' });
      }
    }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/ws') {
      const id = env.ROOMS.idFromName('main');
      return env.ROOMS.get(id).fetch(request);
    }
    if (url.pathname === '/health') {
      return new Response(JSON.stringify({ ok: true }), {
        headers: { 'content-type': 'application/json' },
      });
    }
    return env.ASSETS.fetch(request);
  },
};
