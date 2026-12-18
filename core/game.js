import {
  COLOR_IDS,
  DEFAULT_CONFIG,
  HEARD_RESULTS,
  TIERS,
} from './config.js';

export class GameError extends Error {
  constructor(message, code = 'GAME_ERROR') {
    super(message);
    this.name = 'GameError';
    this.code = code;
  }
}

export function tierOfCount(count, thresholds = DEFAULT_CONFIG.tierThresholds) {
  if (count <= 0) return 'none';
  if (count <= thresholds.lightMax) return 'light';
  if (count <= thresholds.someMax) return 'some';
  return 'many';
}

export function shiftTier(tier, delta) {
  const index = TIERS.indexOf(tier);
  if (index < 0) throw new GameError(`未知声音档位: ${tier}`);
  return TIERS[Math.max(0, Math.min(TIERS.length - 1, index + delta))];
}

export function resolveAttack(row, color) {
  const index = row.indexOf(color);
  const count = index === -1 ? 0 : index + 1;
  return { count, remaining: row.slice(count) };
}

function shufflePick(items, size, rng) {
  const pool = [...items];
  const picked = [];
  for (let i = 0; i < size; i += 1) {
    const j = Math.floor(rng() * pool.length);
    [pool[i], pool[j]] = [pool[j], pool[i]];
    picked.push(pool[i]);
  }
  return picked;
}

export function dealHand({
  rng = Math.random,
  bag = DEFAULT_CONFIG.bag,
  size = DEFAULT_CONFIG.handSize,
  minColors = DEFAULT_CONFIG.minColors,
  maxAttempts = 100,
} = {}) {
  const pool = [];
  for (const [color, count] of Object.entries(bag)) {
    for (let i = 0; i < count; i += 1) pool.push(color);
  }
  if (size > pool.length) throw new GameError('手牌数量超过糖袋总数');
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const hand = shufflePick(pool, size, rng);
    if (new Set(hand).size >= minColors) return hand;
  }
  throw new GameError('无法生成满足颜色数量的手牌');
}

function multisetKey(colors) {
  const counts = {};
  for (const color of colors) counts[color] = (counts[color] || 0) + 1;
  return Object.keys(counts).sort().map((k) => `${k}:${counts[k]}`).join('|');
}

export class Game {
  constructor({
    id = null,
    players,
    rng = Math.random,
    config = {},
    hands = null,
  }) {
    if (!Array.isArray(players) || players.length !== 2) {
      throw new GameError('游戏需要两名玩家');
    }
    this.id = id;
    this.players = [...players];
    this.rng = rng;
    this.config = {
      ...DEFAULT_CONFIG,
      ...config,
      bag: { ...DEFAULT_CONFIG.bag, ...(config.bag || {}) },
      tierThresholds: {
        ...DEFAULT_CONFIG.tierThresholds,
        ...(config.tierThresholds || {}),
      },
    };
    this.phase = 'setup';
    this.turn = null;
    this.log = [];
    this.pendingDefense = null;
    this.winner = null;
    this.loser = null;
    this.states = {};

    for (const id of this.players) {
      const hand = hands?.[id]
        ? [...hands[id]]
        : dealHand({
            rng,
            bag: this.config.bag,
            size: this.config.handSize,
            minColors: this.config.minColors,
          });
      this.states[id] = {
        hand,
        row: [...hand],
        initialRow: null,
        ready: false,
        tokens: this.config.tokens,
        lastTakenCount: 0,
      };
    }
  }

  other(playerId) {
    if (!this.states[playerId]) throw new GameError('未知玩家');
    return this.players[0] === playerId ? this.players[1] : this.players[0];
  }

  arrange(playerId, order) {
    if (this.phase !== 'setup') throw new GameError('当前不在排布阶段');
    const state = this.states[playerId];
    if (!state) throw new GameError('未知玩家');
    if (!Array.isArray(order) || order.length !== state.hand.length) {
      throw new GameError('排布数量不正确');
    }
    if (multisetKey(order) !== multisetKey(state.hand)) {
      throw new GameError('排布颜色与手牌不一致');
    }
    state.row = [...order];
    state.ready = true;

    if (this.players.every((id) => this.states[id].ready)) {
      for (const id of this.players) {
        this.states[id].initialRow = [...this.states[id].row];
      }
      this.phase = 'playing';
      this.turn = this.config.firstAttacker || this.players[this.rng() < 0.5 ? 0 : 1];
    }
  }

  attack(playerId, color) {
    if (this.phase !== 'playing') throw new GameError('当前不在对局中');
    if (this.pendingDefense) throw new GameError('请等待对方处理上一次攻击');
    if (playerId !== this.turn) throw new GameError('还没轮到你');
    if (!COLOR_IDS.includes(color)) throw new GameError('未知颜色');

    const defenderId = this.other(playerId);
    const defender = this.states[defenderId];
    const { count } = resolveAttack(defender.row, color);
    const trueTier = tierOfCount(count, this.config.tierThresholds);

    this.pendingDefense = {
      attackerId: playerId,
      defenderId,
      color,
      trueCount: count,
      trueTier,
    };
    return { over: false, defenderId, color, trueCount: count, trueTier };
  }

  getTrickOptions(playerId) {
    const pd = this.pendingDefense;
    if (!pd || pd.defenderId !== playerId) return null;
    const { tokens } = this.states[playerId];
    return {
      hide: {
        cost: 1,
        available: pd.trueTier !== 'none' && tokens >= 1,
        heard: pd.trueTier !== 'none' ? shiftTier(pd.trueTier, -1) : null,
      },
      fake: {
        cost: 1,
        available: pd.trueTier !== 'many' && tokens >= 1,
        heard: pd.trueTier !== 'many' ? shiftTier(pd.trueTier, 1) : null,
      },
      cover: {
        cost: 2,
        available: tokens >= 2,
        heardOptions: [...HEARD_RESULTS],
      },
    };
  }

  defend(playerId, trick = { type: 'none' }) {
    if (this.phase !== 'playing' || !this.pendingDefense) {
      throw new GameError('当前没有需要处理的攻击');
    }
    const pd = this.pendingDefense;
    if (playerId !== pd.defenderId) throw new GameError('不是你被攻击');
    const state = this.states[playerId];
    const type = trick?.type || 'none';
    let heard = pd.trueTier;

    if (type === 'hide') {
      if (pd.trueTier === 'none') throw new GameError('没有声音可以藏');
      if (state.tokens < 1) throw new GameError('小动作点不足');
      state.tokens -= 1;
      heard = shiftTier(pd.trueTier, -1);
    } else if (type === 'fake') {
      if (pd.trueTier === 'many') throw new GameError('声音已经最大，无法再假装更大');
      if (state.tokens < 1) throw new GameError('小动作点不足');
      state.tokens -= 1;
      heard = shiftTier(pd.trueTier, 1);
    } else if (type === 'cover') {
      if (state.tokens < 2) throw new GameError('小动作点不足');
      if (!HEARD_RESULTS.includes(trick.heard)) throw new GameError('无效的掩盖结果');
      state.tokens -= 2;
      heard = trick.heard;
    } else if (type !== 'none') {
      throw new GameError('未知小动作');
    }

    // 确认出声的同时一次性拿走糖
    state.row = state.row.slice(pd.trueCount);
    state.lastTakenCount = pd.trueCount;
    const emptied = state.row.length === 0;

    const entry = {
      turn: this.log.length + 1,
      attackerId: pd.attackerId,
      defenderId: pd.defenderId,
      color: pd.color,
      trueCount: pd.trueCount,
      trueTier: pd.trueTier,
      trick: type,
      trickHeard: type === 'cover' ? heard : null,
      heard,
    };
    this.log.push(entry);
    this.pendingDefense = null;

    if (emptied) {
      this.phase = 'over';
      this.winner = pd.attackerId;
      this.loser = pd.defenderId;
      this.turn = null;
      return {
        over: true,
        winner: pd.attackerId,
        loser: pd.defenderId,
        attackerId: pd.attackerId,
        defenderId: pd.defenderId,
        heard,
        trueCount: pd.trueCount,
        entry,
      };
    }

    this.turn = pd.defenderId;
    return {
      over: false,
      attackerId: pd.attackerId,
      defenderId: pd.defenderId,
      heard,
      trueCount: pd.trueCount,
      entry,
    };
  }

  publicLog() {
    return this.log.map((entry) => ({
      turn: entry.turn,
      attackerId: entry.attackerId,
      defenderId: entry.defenderId,
      color: entry.color,
      heard: entry.heard,
    }));
  }

  fullLog() {
    return this.log.map((entry) => ({ ...entry }));
  }

  getSnapshot(viewerId) {
    const me = this.states[viewerId];
    if (!me) throw new GameError('未知玩家');
    const opponentId = this.other(viewerId);
    const opponent = this.states[opponentId];

    const snapshot = {
      gameId: this.id,
      phase: this.phase,
      bag: { ...this.config.bag },
      handSize: this.config.handSize,
      tokensMax: this.config.tokens,
      you: {
        id: viewerId,
        row: [...me.row],
        hand: [...me.hand],
        initialRow: me.initialRow ? [...me.initialRow] : null,
        ready: me.ready,
        tokens: me.tokens,
        lastTakenCount: me.lastTakenCount,
      },
      opponent: {
        id: opponentId,
        ready: opponent.ready,
      },
      turn: this.turn,
      log: this.publicLog(),
      waitingForDefense: false,
      pendingDefense: null,
    };

    if (this.phase === 'playing' && this.pendingDefense) {
      const pd = this.pendingDefense;
      if (pd.defenderId === viewerId) {
        snapshot.pendingDefense = {
          color: pd.color,
          trueCount: pd.trueCount,
          trueTier: pd.trueTier,
          options: this.getTrickOptions(viewerId),
        };
      } else {
        snapshot.waitingForDefense = true;
      }
    }

    if (this.phase === 'over') {
      snapshot.reveal = {
        winner: this.winner,
        loser: this.loser,
        rows: Object.fromEntries(
          this.players.map((id) => [
            id,
            {
              initialRow: [...this.states[id].initialRow],
              remaining: [...this.states[id].row],
            },
          ]),
        ),
        log: this.fullLog(),
      };
    }

    return snapshot;
  }
}
