import { Game } from './core/game.js';
import { COLOR_IDS, DEFAULT_CONFIG } from './core/config.js';

function shuffleColors(colors) {
  const arr = [...colors];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export class LocalSoloRoom {
  constructor({ onState, onSound, onError, delay = 600 } = {}) {
    this.onState = onState;
    this.onSound = onSound;
    this.onError = onError;
    this.delay = delay;
    this.roomId = 'LOCAL';
    this.scores = { p1: 0, p2: 0 };
    this.gameNo = 0;
    this.rematchVotes = new Set();
    this.botTimer = null;
    this.game = null;
    this.startNewGame();
    this.emit();
    this.scheduleBot();
  }

  startNewGame() {
    this.gameNo += 1;
    this.rematchVotes.clear();
    this.game = new Game({
      id: `g${this.gameNo}`,
      players: ['p1', 'p2'],
      config: DEFAULT_CONFIG,
    });
  }

  snapshot() {
    return {
      type: 'state',
      roomId: this.roomId,
      gameNo: this.gameNo,
      you: { slot: 'p1', connected: true },
      opponentConnected: true,
      opponentJoined: true,
      opponentIsBot: true,
      solo: true,
      local: true,
      scores: { ...this.scores },
      game: this.game.getSnapshot('p1'),
      rematchYou: this.rematchVotes.has('p1'),
      rematchOpponent: this.rematchVotes.has('p2'),
    };
  }

  emit() {
    this.onState?.(this.snapshot());
  }

  fail(error) {
    this.onError?.(error?.message || '出错了');
    this.emit();
  }

  arrange(order) {
    try {
      this.game.arrange('p1', order);
      this.emit();
      this.scheduleBot();
    } catch (error) {
      this.fail(error);
    }
  }

  attack(color) {
    try {
      this.game.attack('p1', color);
      this.emit();
      this.scheduleBot();
    } catch (error) {
      this.fail(error);
    }
  }

  defend(trick) {
    try {
      const result = this.game.defend('p1', trick);
      if (result.over) this.scores[this.game.winner] += 1;
      this.emit();
      this.scheduleBot();
    } catch (error) {
      this.fail(error);
    }
  }

  rematch() {
    try {
      if (this.game.phase !== 'over') return;
      this.rematchVotes.add('p1');
      if (this.rematchVotes.size === 2) this.startNewGame();
      this.emit();
      this.scheduleBot();
    } catch (error) {
      this.fail(error);
    }
  }

  chooseBotColor() {
    const lastHeard = {};
    for (const entry of this.game.log) {
      if (entry.attackerId === 'p2') lastHeard[entry.color] = entry.heard;
    }
    const candidates = COLOR_IDS.filter((id) => lastHeard[id] !== 'none');
    const pool = candidates.length ? candidates : COLOR_IDS;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  chooseBotTrick() {
    const snap = this.game.getSnapshot('p2');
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

  scheduleBot() {
    if (!this.game) return;
    if (this.botTimer) return;
    const game = this.game;
    let action = null;

    if (game.phase === 'setup') {
      if (!game.states.p2.ready) {
        action = () => { this.game.arrange('p2', shuffleColors(game.states.p2.hand)); };
      }
    } else if (game.phase === 'playing') {
      if (game.pendingDefense && game.pendingDefense.defenderId === 'p2') {
        action = () => {
          const result = this.game.defend('p2', this.chooseBotTrick());
          if (result.over) this.scores[this.game.winner] += 1;
          if (result.attackerId === 'p1') this.onSound?.(result.heard);
        };
      } else if (game.turn === 'p2' && !game.pendingDefense) {
        action = () => { this.game.attack('p2', this.chooseBotColor()); };
      }
    } else if (game.phase === 'over') {
      if (this.rematchVotes.has('p1') && !this.rematchVotes.has('p2')) {
        action = () => {
          this.rematchVotes.add('p2');
          if (this.rematchVotes.size === 2) this.startNewGame();
        };
      }
    }

    if (!action) return;
    this.botTimer = setTimeout(() => {
      this.botTimer = null;
      if (this.game !== game) return;
      try {
        action();
        this.emit();
        this.scheduleBot();
      } catch (error) {
        this.fail(error);
      }
    }, this.delay);
  }
}
