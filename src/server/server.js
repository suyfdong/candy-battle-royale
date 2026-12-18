import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { Game, GameError } from '../core/game.js';
import { DEFAULT_CONFIG, COLOR_IDS } from '../core/config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '../../public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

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
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function serveStatic(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  const pathname = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  let filePath;
  if (pathname === '/core/config.js') {
    filePath = path.resolve(__dirname, '../core/config.js');
  } else {
    filePath = path.resolve(PUBLIC_DIR, `.${pathname}`);
    if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath);
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(data);
  });
}

export function createAppServer({
  port = 3000,
  host = '0.0.0.0',
  rng = Math.random,
  config = {},
  botDelay = 550,
  log = () => {},
} = {}) {
  const rooms = new Map();
  const gameConfig = {
    ...DEFAULT_CONFIG,
    ...config,
    bag: { ...DEFAULT_CONFIG.bag, ...(config.bag || {}) },
    tierThresholds: {
      ...DEFAULT_CONFIG.tierThresholds,
      ...(config.tierThresholds || {}),
    },
  };

  const httpServer = http.createServer((req, res) => serveStatic(req, res));
  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });

  function createRoom() {
    let id;
    do {
      id = makeRoomCode();
    } while (rooms.has(id));
    const room = {
      id,
      slots: { p1: null, p2: null },
      scores: { p1: 0, p2: 0 },
      game: null,
      gameNo: 0,
      rematchVotes: new Set(),
    };
    rooms.set(id, room);
    return room;
  }

  function startNewGame(room) {
    room.gameNo += 1;
    room.rematchVotes.clear();
    room.game = new Game({
      id: `g${room.gameNo}`,
      players: ['p1', 'p2'],
      rng,
      config: gameConfig,
    });
  }

  function buildState(room, slotId) {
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

  function broadcastState(room) {
    for (const slotId of ['p1', 'p2']) {
      const slot = room.slots[slotId];
      if (slot?.ws) send(slot.ws, buildState(room, slotId));
    }
  }

  function attachSlot(room, slotId, ws, token) {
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
    broadcastState(room);
  }

  function doArrange(room, slotId, order) {
    room.game.arrange(slotId, order);
    broadcastState(room);
    scheduleBot(room);
  }

  function doAttack(room, slotId, color) {
    const result = room.game.attack(slotId, color);
    if (result.over) room.scores[room.game.winner] += 1;
    broadcastState(room);
    scheduleBot(room);
    return result;
  }

  function doDefend(room, slotId, trick) {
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
    broadcastState(room);
    scheduleBot(room);
    return result;
  }

  function doRematch(room, slotId) {
    if (!room.game || room.game.phase !== 'over') {
      throw new GameError('本局还没结束');
    }
    room.rematchVotes.add(slotId);
    if (room.rematchVotes.size === 2) startNewGame(room);
    broadcastState(room);
    scheduleBot(room);
  }

  function shuffleColors(colors) {
    const arr = [...colors];
    for (let i = arr.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function chooseBotColor(game) {
    const lastHeard = {};
    for (const entry of game.log) {
      if (entry.attackerId === 'p2') lastHeard[entry.color] = entry.heard;
    }
    const candidates = COLOR_IDS.filter((id) => lastHeard[id] !== 'none');
    const pool = candidates.length ? candidates : COLOR_IDS;
    return pool[Math.floor(rng() * pool.length)];
  }

  function chooseBotTrick(game) {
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
        heard: opts.cover.heardOptions[Math.floor(rng() * opts.cover.heardOptions.length)],
      });
    }
    const total = actions.reduce((sum, a) => sum + a.weight, 0);
    let roll = rng() * total;
    for (const action of actions) {
      roll -= action.weight;
      if (roll <= 0) {
        return action.type === 'cover'
          ? { type: 'cover', heard: action.heard }
          : { type: action.type };
      }
    }
    return { type: 'none' };
  }

  function scheduleBot(room) {
    if (!room.solo || !room.game) return;
    if (room.botTimer) return;
    const game = room.game;
    let action = null;

    if (game.phase === 'setup') {
      if (!game.states.p2.ready) {
        action = () => doArrange(room, 'p2', shuffleColors(game.states.p2.hand));
      }
    } else if (game.phase === 'playing') {
      if (game.pendingDefense && game.pendingDefense.defenderId === 'p2') {
        action = () => doDefend(room, 'p2', chooseBotTrick(game));
      } else if (game.turn === 'p2' && !game.pendingDefense) {
        action = () => doAttack(room, 'p2', chooseBotColor(game));
      }
    } else if (game.phase === 'over') {
      if (room.rematchVotes.has('p1') && !room.rematchVotes.has('p2')) {
        action = () => doRematch(room, 'p2');
      }
    }

    if (!action) return;
    room.botTimer = setTimeout(() => {
      room.botTimer = null;
      if (room.game !== game) return;
      try {
        action();
      } catch (error) {
        log('bot action failed', error);
        broadcastState(room);
      }
    }, botDelay);
  }

  function handleMessage(ws, raw) {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      send(ws, { type: 'error', code: 'BAD_MESSAGE', message: '消息格式错误' });
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    try {
      if (msg.type === 'create') {
        if (ws.session) throw new GameError('已在房间中');
        const room = createRoom();
        const token = makeToken();
        if (msg.solo) {
          room.solo = true;
          room.slots.p2 = { id: 'p2', token: null, ws: null, connected: true, isBot: true };
        }
        attachSlot(room, 'p1', ws, token);
        if (msg.solo) {
          startNewGame(room);
          broadcastState(room);
          scheduleBot(room);
        }
        return;
      }

      if (msg.type === 'join') {
        const roomId = String(msg.roomId || '').trim().toUpperCase();
        const room = rooms.get(roomId);
        if (!room) throw new GameError('房间不存在', 'ROOM_NOT_FOUND');

        if (msg.token) {
          for (const slotId of ['p1', 'p2']) {
            if (room.slots[slotId]?.token === msg.token) {
              attachSlot(room, slotId, ws, msg.token);
              return;
            }
          }
        }

        if (ws.session) throw new GameError('已在房间中');
        if (room.slots.p2) throw new GameError('房间已满', 'ROOM_FULL');
        if (!room.slots.p1) {
          // Room exists but creator disconnected before attach; allow p2? Treat as full/expired.
          throw new GameError('房间已失效', 'ROOM_NOT_FOUND');
        }
        const token = makeToken();
        attachSlot(room, 'p2', ws, token);
        startNewGame(room);
        broadcastState(room);
        return;
      }

      const session = ws.session;
      if (!session) throw new GameError('尚未进入房间');
      const { room, slotId } = session;

      if (msg.type === 'arrange') {
        if (!room.game) throw new GameError('游戏尚未开始');
        doArrange(room, slotId, msg.order);
        return;
      }

      if (msg.type === 'attack') {
        if (!room.game) throw new GameError('游戏尚未开始');
        doAttack(room, slotId, msg.color);
        return;
      }

      if (msg.type === 'defend') {
        if (!room.game) throw new GameError('游戏尚未开始');
        doDefend(room, slotId, msg.trick);
        return;
      }

      if (msg.type === 'rematch') {
        doRematch(room, slotId);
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
        log('unhandled error', error);
        send(ws, { type: 'error', code: 'SERVER_ERROR', message: '服务器出错了' });
      }
    }
  }

  wss.on('connection', (ws) => {
    ws.session = null;
    ws.on('message', (raw) => handleMessage(ws, raw));
    ws.on('close', () => {
      const session = ws.session;
      if (!session) return;
      const { room, slotId } = session;
      const slot = room.slots[slotId];
      if (slot && slot.ws === ws) {
        slot.ws = null;
        slot.connected = false;
        broadcastState(room);
      }
    });
    ws.on('error', () => {});
  });

  const server = {
    httpServer,
    wss,
    rooms,
    listen() {
      return new Promise((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(port, host, () => {
          const address = httpServer.address();
          resolve(address.port);
        });
      });
    },
    close() {
      return new Promise((resolve) => {
        for (const room of rooms.values()) {
          if (room.botTimer) {
            clearTimeout(room.botTimer);
            room.botTimer = null;
          }
        }
        for (const client of wss.clients) {
          try {
            client.terminate();
          } catch {
            // ignore
          }
        }
        wss.close(() => {
          httpServer.close(() => resolve());
        });
      });
    },
  };

  return server;
}

async function main() {
  const port = Number(process.env.PORT || 3000);
  const app = createAppServer({ port });
  const actualPort = await app.listen();
  console.log(`糖果大逃杀 prototype running at http://localhost:${actualPort}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
