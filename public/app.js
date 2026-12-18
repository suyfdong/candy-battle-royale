import { COLORS, COLOR_NAMES, TIER_LABELS } from './core/config.js';
import { playHeard, unlockAudio } from './audio.js';
import { LocalSoloRoom } from './local-solo.js';

const COLOR_MAP = Object.fromEntries(COLORS.map((c) => [c.id, c]));
const SESSION_KEY = 'cbr_session_v1';

const screenEl = document.getElementById('screen');
const topRightEl = document.getElementById('topRight');
const toastEl = document.getElementById('toast');

const params = new URLSearchParams(location.search);
let joinRoomId = (params.get('room') || '').toUpperCase() || null;

function readSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.roomId || !parsed.token) return null;
    return parsed;
  } catch {
    return null;
  }
}

let session = readSession();
if (session && joinRoomId !== session.roomId) session = null;
if (!joinRoomId) session = null;

let ws = null;
let pendingQueue = [];
let connectTimer = null;
let localMode = false;
let localSolo = null;
let state = null;
let connection = 'connecting';
let reconnectTimer = null;

let setupKey = null;
let localOrder = null;
let selectedIndex = null;
let localDirty = false;
let coverOpen = false;
let actionLock = false;
let toastTimer = null;

function showToast(text) {
  toastEl.textContent = text;
  toastEl.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2400);
}

function saveSession() {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // ignore storage errors
  }
}

function send(payload) {
  if (localMode) return false;
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
    return true;
  }
  pendingQueue.push(payload);
  if (connection !== 'connecting' || !ws) connect();
  showToast('正在连接联机服务…');
  return true;
}

function startLocalSolo() {
  if (localMode) return;
  localMode = true;
  actionLock = false;
  pendingQueue = [];
  if (connectTimer) {
    clearTimeout(connectTimer);
    connectTimer = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (ws) {
    const old = ws;
    ws = null;
    try {
      old.close();
    } catch {
      // ignore
    }
  }
  session = null;
  joinRoomId = null;
  state = null;
  setupKey = null;
  localOrder = null;
  selectedIndex = null;
  coverOpen = false;
  connection = 'local';
  if (location.search) history.replaceState(null, '', location.pathname);
  localSolo = new LocalSoloRoom({
    onState: (msg) => handleState(msg),
    onSound: (heard) => playHeard(heard),
    onError: (message) => showToast(message),
  });
  render();
}

function connect() {
  if (localMode) return;
  connection = 'connecting';
  render();

  if (connectTimer) clearTimeout(connectTimer);
  connectTimer = setTimeout(() => {
    connectTimer = null;
    if (localMode || connection !== 'connecting') return;
    connection = 'offline';
    actionLock = false;
    pendingQueue = [];
    const old = ws;
    ws = null;
    if (old) {
      try {
        old.close();
      } catch {
        // ignore
      }
    }
    showToast('联机服务连接不上，可先点“单人练手”');
    render();
  }, 4000);

  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const wsUrl = window.CBR_WS_URL || `${proto}://${location.host}/ws`;
  const socket = new WebSocket(wsUrl);
  ws = socket;
  let opened = false;

  socket.addEventListener('open', () => {
    opened = true;
    if (localMode || ws !== socket) {
      try {
        socket.close();
      } catch {
        // ignore
      }
      return;
    }
    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
    connection = 'open';
    if (session && session.roomId === joinRoomId) {
      socket.send(JSON.stringify({ type: 'join', roomId: session.roomId, token: session.token }));
    } else if (joinRoomId && !state) {
      socket.send(JSON.stringify({ type: 'join', roomId: joinRoomId }));
    }
    const queued = pendingQueue;
    pendingQueue = [];
    for (const payload of queued) {
      socket.send(JSON.stringify(payload));
    }
    render();
  });

  socket.addEventListener('message', (event) => {
    if (localMode || ws !== socket) return;
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    handleMessage(msg);
  });

  socket.addEventListener('close', () => {
    if (localMode || ws !== socket) return;
    ws = null;
    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
    if (connection === 'offline') {
      render();
      return;
    }
    if (!opened) {
      connection = 'offline';
      actionLock = false;
      pendingQueue = [];
      showToast('联机服务连接不上，可先点“单人练手”');
      render();
      return;
    }
    connection = 'connecting';
    actionLock = false;
    render();
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, 1500);
  });

  socket.addEventListener('error', () => {});
}

function handleMessage(msg) {
  if (msg.type === 'session') {
    session = { roomId: msg.roomId, playerId: msg.playerId, token: msg.token };
    joinRoomId = msg.roomId;
    saveSession();
    if (location.search !== `?room=${msg.roomId}`) {
      history.replaceState(null, '', `${location.pathname}?room=${msg.roomId}`);
    }
    render();
    return;
  }

  if (msg.type === 'state') {
    handleState(msg);
    return;
  }

  if (msg.type === 'sound') {
    playHeard(msg.heard);
    return;
  }

  if (msg.type === 'error') {
    actionLock = false;
    if (msg.code === 'ROOM_NOT_FOUND') {
      resetRoomState('房间不存在或已失效，请重新开一局');
      return;
    }
    showToast(msg.message || '出错了');
    render();
  }
}

function resetRoomState(message) {
  session = null;
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore
  }
  state = null;
  setupKey = null;
  localOrder = null;
  selectedIndex = null;
  localDirty = false;
  coverOpen = false;
  actionLock = false;
  joinRoomId = null;
  if (location.search) history.replaceState(null, '', location.pathname);
  render();
  if (message) showToast(message);
}

function handleState(msg) {
  actionLock = false;
  state = msg;
  const game = msg.game;
  if (game) {
    const key = `${msg.roomId}:${msg.gameNo}`;
    if (key !== setupKey) {
      setupKey = key;
      localOrder = game.phase === 'setup' ? [...game.you.row] : null;
      selectedIndex = null;
      localDirty = false;
      coverOpen = false;
    } else if (game.phase === 'setup' && Array.isArray(localOrder)) {
      if (localOrder.length !== game.you.row.length) {
        localOrder = [...game.you.row];
      }
    }
    if (game.phase !== 'setup') selectedIndex = null;
    if (game.phase !== 'playing' || !game.pendingDefense) coverOpen = false;

  }
  render();
}

function setView(html, view) {
  screenEl.className = `screen view-${view}`;
  screenEl.innerHTML = html;
}

function render() {
  renderTop();
  if (!state) {
    setView(renderLanding(), 'landing');
    return;
  }
  if (!state.game) {
    setView(renderWaiting(), 'waiting');
    return;
  }
  const game = state.game;
  if (game.phase === 'setup') {
    setView(renderSetup(game), 'setup');
  } else if (game.phase === 'playing') {
    setView(renderPlaying(game), 'playing');
    requestAnimationFrame(() => {
      document.querySelectorAll('.candy-scroll').forEach((el) => {
        el.scrollTop = el.scrollHeight;
      });
    });
  } else {
    setView(renderOver(game), 'over');
  }
}

function oppLabel() {
  return state?.opponentIsBot ? '机器人' : '对方';
}

function renderTop() {
  if (localMode) {
    topRightEl.innerHTML = '<span class="status-dot online"></span><span class="room-chip">单机</span>';
    return;
  }
  if (connection === 'offline') {
    topRightEl.innerHTML = '<span class="status-dot offline"></span><span>联机不可用</span>';
    return;
  }
  const bits = [];
  if (connection === 'open') {
    bits.push('<span class="status-dot online" title="已连接"></span>');
  } else {
    bits.push(`<span class="status-dot"></span><span>${connection === 'connecting' ? '连接中…' : '重连中…'}</span>`);
  }
  const roomId = state?.roomId || session?.roomId;
  if (roomId) bits.push(`<span class="room-chip">房间 ${roomId}</span>`);
  topRightEl.innerHTML = bits.join('');
}

function renderCandy(colorId, opts = {}) {
  const color = COLOR_MAP[colorId];
  const name = COLOR_NAMES[colorId] || colorId;
  if (opts.back) {
    return `<div class="candy${opts.small ? ' small' : ''} back" aria-hidden="true">?</div>`;
  }
  const classes = [
    'candy',
    opts.small ? 'small' : '',
    opts.interactive ? 'selectable' : '',
    opts.selected ? 'selected' : '',
    opts.removed ? 'removed' : '',
    opts.latest ? 'latest' : '',
    opts.pending ? 'pending-take' : '',
  ]
    .filter(Boolean)
    .join(' ');
  if (opts.interactive) {
    return `<button type="button" class="${classes}" style="--c:${color.hex}" data-action="candy-select" data-index="${opts.index}" aria-label="${name}色糖${opts.selected ? '，已选中' : ''}">${name}</button>`;
  }
  return `<div class="${classes}" style="--c:${color.hex}" aria-label="${name}色糖">${name}</div>`;
}

function renderRow(order, opts = {}) {
  const removedCount = opts.removedCount ?? 0;
  const items = order.map((color, idx) => ({ color, idx })).reverse();
  const bright = items.filter((item) => item.idx >= removedCount);
  const removedItems = items.filter((item) => item.idx < removedCount);

  const previewTakeCount = opts.previewTakeCount ?? 0;
  const previewEnd = removedCount + previewTakeCount;
  const candyFor = (item, mode) =>
    renderCandy(item.color, {
      interactive: opts.interactive,
      index: item.idx,
      selected: opts.selectedIndex === item.idx,
      removed: mode !== 'bright',
      latest: mode === 'latest',
      pending: mode === 'bright' && item.idx < previewEnd,
      small: opts.small,
    });

  const parts = [];
  if (bright.length) {
    parts.push(bright.map((item) => candyFor(item, 'bright')).join(''));
    parts.push(`<div class="edge-label near">${opts.nearLabel || '近端（你）'}</div>`);
  }
  if (previewTakeCount > 0) {
    parts.push(`<div class="removed-divider preview">本次将拿走 ${previewTakeCount} 颗</div>`);
  }

  if (removedItems.length) {
    let latestItems = [];
    let olderItems = removedItems;
    if (typeof opts.latestRemovedCount === 'number') {
      const n = Math.max(0, Math.min(opts.latestRemovedCount, removedItems.length));
      latestItems = removedItems.slice(0, n);
      olderItems = removedItems.slice(n);
    }

    if (latestItems.length) {
      parts.push(`<div class="removed-divider latest">本次拿走 ${latestItems.length} 颗</div>`);
      parts.push(latestItems.map((item) => candyFor(item, 'latest')).join(''));
    }
    if (olderItems.length) {
      let label;
      if (typeof opts.latestRemovedCount === 'number') {
        label = `此前拿走 ${olderItems.length} 颗`;
      } else {
        label = bright.length ? `已拿走 ${olderItems.length} 颗` : '已全部拿走';
      }
      parts.push(`<div class="removed-divider">${label}</div>`);
      parts.push(olderItems.map((item) => candyFor(item, 'older')).join(''));
    }
  }

  return `
    <div class="candy-row-wrap">
      <div class="edge-label">远端</div>
      <div class="candy-row">${parts.join('')}</div>
    </div>
  `;
}

function renderBag(bag) {
  const chips = Object.entries(bag)
    .map(([id, count]) => {
      const color = COLOR_MAP[id];
      const name = COLOR_NAMES[id] || id;
      return `<span class="bag-chip" title="${name}色 ${count} 颗"><span class="bag-dot" style="--c:${color?.hex || '#999'}"></span>${count}</span>`;
    })
    .join('');
  return `<div class="bag-strip"><span class="bag-label">糖袋</span>${chips}</div>`;
}
function renderScoreboard() {
  const myId = state.game.you.id;
  const oppId = state.game.opponent.id;
  const mine = state.scores[myId] || 0;
  const theirs = state.scores[oppId] || 0;
  return `
    <div class="scoreboard">
      <span class="score-label">战绩</span>
      <span class="score-nums"><b>你 ${mine}</b><span class="colon">:</span><b>${theirs} ${oppLabel()}</b></span>
    </div>
  `;
}
function renderVoiceNote() {
  if (state?.opponentIsBot) {
    return `<div class="voice-foot">🤖 人机练习</div>`;
  }
  return `<div class="voice-foot">🔊 原型请用微信/电话开语音 · 小游戏版内置语音</div>`;
}
function renderLanding() {
  const candies = COLORS.map((c) => `<div class="candy" style="--c:${c.hex}">${c.name}</div>`).join('');
  const joining = joinRoomId && !state;
  return `
    <section class="card hero">
      <span class="hero-kicker">双人 · 开麦 · 心理战</span>
      <h1>糖果大逃杀</h1>
      <p>先被清空的输。排糖、喊色、听声，也听演技。</p>
      <div class="hero-candies" aria-hidden="true">${candies}</div>
      <div class="landing-actions">
        <button class="btn primary block" data-action="create-room">开一局 · 邀请好友</button>
        <button class="btn ghost block" data-action="create-solo">单人练手（人机）</button>
        ${connection === 'offline' ? '<div class="offline-note">联机服务暂时连不上，可先单人练手；检查网络后再试联机。</div>' : ''}
        ${joining ? `<div class="waiting-line"><span class="pulse-dot"></span><span>${connection === 'open' ? '正在进房…' : '连接中…'}</span></div>` : ''}
      </div>
    </section>

    <section class="card rules-card">
      <ul class="rules-list">
        <li><span class="rule-num">1</span><span><b>排糖</b> 糖袋随机抓一把，自己排顺序，对手看不到</span></li>
        <li><span class="rule-num">2</span><span><b>喊色</b> 对手从近端拿到第一颗该色（含）</span></li>
        <li><span class="rule-num">3</span><span><b>出声</b> 点按钮一次拿走，可藏声／假声／掩盖</span></li>
      </ul>
    </section>
    ${renderVoiceNote()}
  `;
}
function roomLink(roomId) {
  return `${location.origin}${location.pathname}?room=${roomId}`;
}

function renderWaiting() {
  const roomId = state.roomId;
  const link = roomLink(roomId);
  return `
    <section class="card wait-card">
      <div class="section-title"><h2>等好友进房</h2></div>
      <div class="wait-code"><div class="code-box">${roomId}</div></div>
      <div class="wait-link">
        <input type="text" readonly value="${link}" aria-label="邀请链接" id="inviteLink" />
        <button class="btn ghost small" data-action="copy-link">复制</button>
      </div>
      <div class="waiting-line"><span class="pulse-dot"></span><span>${state.opponentConnected ? '已连接…' : '把链接发给 TA'}</span></div>
    </section>
    ${renderVoiceNote()}
  `;
}
function renderSetup(game) {
  if (!Array.isArray(localOrder) || localOrder.length !== game.you.row.length) {
    localOrder = [...game.you.row];
  }
  const locked = game.you.ready;
  const candies = renderRow(localOrder, {
    interactive: !locked,
    selectedIndex: selectedIndex,
    nearLabel: '近端（你）',
  });
  return `
    <section class="card setup-card">
      <div class="section-title"><h2>排好你的糖</h2><span class="sub">下 = 近端 · 点两颗交换</span></div>
      ${renderBag(game.bag)}
      <div class="setup-row">${candies}</div>
      <div class="status-row">
        <span class="chip ${locked ? 'ok' : ''}">你 ${locked ? '已排好' : '排布中'}</span>
        <span class="chip ${game.opponent.ready ? 'ok' : ''}">${oppLabel()} ${game.opponent.ready ? '已排好' : '排布中'}</span>
      </div>
      <button class="btn primary block" data-action="arrange-confirm" ${locked ? 'disabled' : ''}>${locked ? `等${oppLabel()}…` : '确认排布'}</button>
    </section>
    ${renderVoiceNote()}
  `;
}
function renderPlaying(game) {
  const tokens = game.you.tokens;
  const maxTokens = game.tokensMax;
  const dots = '●'.repeat(tokens) + '○'.repeat(Math.max(0, maxTokens - tokens));

  const myInitialRow = game.you.initialRow || game.you.row;
  const previouslyRemoved = myInitialRow.length - game.you.row.length;
  const previewTakeCount = game.pendingDefense ? game.pendingDefense.trueCount : 0;
  const latestRemovedCount = game.pendingDefense ? 0 : (game.you.lastTakenCount || 0);

  const ownPanel = `
    <div class="player-panel you">
      <div class="panel-head">
        <h3>你的糖</h3>
        <span class="meta">剩 ${game.you.row.length} <span class="token-dots">${dots}</span></span>
      </div>
      <div class="candy-scroll">
        ${renderRow(myInitialRow, {
          removedCount: previouslyRemoved,
          latestRemovedCount,
          previewTakeCount,
          nearLabel: '近端',
        })}
      </div>
    </div>
  `;

  const oppPanel = `
    <div class="player-panel opponent">
      <div class="panel-head"><h3>${oppLabel()}</h3><span class="meta">?</span></div>
      <div class="hidden-stack">
        ${renderCandy(null, { back: true })}
        ${renderCandy(null, { back: true })}
        ${renderCandy(null, { back: true })}
        ${renderCandy(null, { back: true })}
        ${renderCandy(null, { back: true })}
      </div>
      <div class="hidden-hint">隐藏</div>
    </div>
  `;

  return `
    <div class="play-layout">
      <div class="play-main">
        ${renderScoreboard()}
        <section class="card board-card">
          ${renderBag(game.bag)}
          <div class="board-grid">
            ${ownPanel}
            ${oppPanel}
          </div>
          ${renderLog(game)}
        </section>
      </div>
      <div class="play-side">
        ${renderActionPanel(game)}
        ${renderVoiceNote()}
      </div>
    </div>
  `;
}
function renderActionPanel(game) {
  const myId = game.you.id;

  if (game.pendingDefense) {
    const pd = game.pendingDefense;
    const opt = pd.options;
    const tokens = game.you.tokens;
    const colorName = COLOR_NAMES[pd.color];
    const dots = '●'.repeat(tokens) + '○'.repeat(Math.max(0, game.tokensMax - tokens));

    const hideDesc = opt.hide.available
      ? `→ ${TIER_LABELS[opt.hide.heard]}`
      : pd.trueTier === 'none'
        ? '无声音可藏'
        : '点数不足';
    const fakeDesc = opt.fake.available
      ? `→ ${TIER_LABELS[opt.fake.heard]}`
      : pd.trueTier === 'many'
        ? '已最大'
        : '点数不足';
    const coverDesc = opt.cover.available ? '任选结果' : '点数不足';

    const coverPicker = coverOpen && opt.cover.available
      ? `
        <div class="cover-picker">
          <button class="btn ghost" data-action="defend-cover" data-heard="none">${TIER_LABELS.none}</button>
          <button class="btn ghost" data-action="defend-cover" data-heard="light">${TIER_LABELS.light}</button>
          <button class="btn ghost" data-action="defend-cover" data-heard="some">${TIER_LABELS.some}</button>
          <button class="btn ghost" data-action="defend-cover" data-heard="many">${TIER_LABELS.many}</button>
          <button class="btn ghost" data-action="defend-cover" data-heard="blurry">${TIER_LABELS.blurry}</button>
        </div>
      `
      : '';

    return `
      <div class="card action-card defend-card">
        <div class="action-head">
          <p class="action-title">${oppLabel()}喊「${colorName}」</p>
          <span class="tokens-mini">${dots}</span>
        </div>
        <div class="preview-pill${pd.trueCount === 0 ? ' zero' : ''}">${
          pd.trueCount > 0
            ? `本次从近端拿走 <b>${pd.trueCount}</b> 颗`
            : `没有「${colorName}」，拿走 <b>0</b> 颗`
        }</div>
        <button class="btn primary block" data-action="defend-none">正常出声</button>
        <div class="trick-grid">
          <button class="trick-btn" data-action="defend-trick" data-trick="hide" ${opt.hide.available ? '' : 'disabled'}>
            <span class="name">藏声 <span class="cost">1点</span></span>
            <span class="desc">${hideDesc}</span>
          </button>
          <button class="trick-btn" data-action="defend-trick" data-trick="fake" ${opt.fake.available ? '' : 'disabled'}>
            <span class="name">假声 <span class="cost">1点</span></span>
            <span class="desc">${fakeDesc}</span>
          </button>
          <button class="trick-btn danger" data-action="cover-toggle" ${opt.cover.available ? '' : 'disabled'}>
            <span class="name">掩盖 <span class="cost">2点</span></span>
            <span class="desc">${coverDesc}</span>
          </button>
        </div>
        ${coverPicker}
      </div>
    `;
  }

  if (game.waitingForDefense) {
    return `
      <div class="card action-card waiting-card">
        <p class="action-title">${oppLabel()}正在拿糖<span class="loading-dots"></span></p>
      </div>
    `;
  }

  if (game.turn === myId) {
    const colorButtons = COLORS.map(
      (color) => `
        <button class="color-btn" data-action="attack" data-color="${color.id}" aria-label="喊${color.name}色">
          <span class="dot" style="--c:${color.hex}"></span>
          <span>${color.name}</span>
        </button>
      `,
    ).join('');
    return `
      <div class="card action-card attack-card">
        <p class="action-title">轮到你喊色</p>
        <div class="color-picker">${colorButtons}</div>
      </div>
    `;
  }

  return `
    <div class="card action-card waiting-card">
      <p class="action-title">等${oppLabel()}出招<span class="loading-dots"></span></p>
    </div>
  `;
}
function renderLog(game) {
  const myId = game.you.id;
  const entries = game.log.slice(-3).reverse();
  if (!entries.length) {
    return `<div class="log-strip"><span class="log-label">听声</span><span class="log-empty">—</span></div>`;
  }
  const items = entries
    .map((entry) => {
      const color = COLOR_MAP[entry.color];
      const mine = entry.attackerId === myId;
      const who = mine ? '你' : oppLabel();
      const verb = mine ? '听到' : '发出';
      const heard = TIER_LABELS[entry.heard] || entry.heard;
      return `
        <span class="log-chip">
          <span class="log-dot" style="--c:${color?.hex || '#999'}"></span>
          ${who}喊${COLOR_NAMES[entry.color]}·${verb}${heard}
        </span>
      `;
    })
    .join('');
  return `<div class="log-strip"><span class="log-label">听声</span><div class="log-chips">${items}</div></div>`;
}
function renderOver(game) {
  const myId = game.you.id;
  const oppId = game.opponent.id;
  const reveal = game.reveal;
  const won = reveal.winner === myId;

  const panel = (id, label, cls) => {
    const data = reveal.rows[id];
    const removedCount = data.initialRow.length - data.remaining.length;
    return `
      <div class="player-panel ${cls}">
        <div class="panel-head"><h3>${label}</h3><span class="meta">剩 ${data.remaining.length}</span></div>
        ${renderRow(data.initialRow, {
          removedCount,
          small: true,
          nearLabel: '近端',
        })}
      </div>
    `;
  };

  const rematchText = state.rematchYou ? `等${oppLabel()}…` : '再来一局';

  return `
    <section class="card result-card">
      <p class="result-title ${won ? 'win' : 'lose'}">${won ? '你赢了！' : `${oppLabel()}赢了`}</p>
      ${renderScoreboard()}
      <div class="reveal-grid">
        ${panel(myId, '你的排布', 'you')}
        ${panel(oppId, `${oppLabel()}排布`, 'opponent')}
      </div>
      <div class="rematch-area">
        <button class="btn mint block" data-action="rematch" ${state.rematchYou ? 'disabled' : ''}>${rematchText}</button>
        ${state.rematchYou ? `<div class="waiting-small">等${oppLabel()}…</div>` : ''}
        ${state.opponentConnected ? '' : '<div class="waiting-small">对方掉线了…</div>'}
      </div>
    </section>
    ${renderVoiceNote()}
  `;
}
async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through
  }
  try {
    const input = document.createElement('textarea');
    input.value = text;
    input.style.position = 'fixed';
    input.style.opacity = '0';
    document.body.appendChild(input);
    input.select();
    const ok = document.execCommand('copy');
    input.remove();
    return ok;
  } catch {
    return false;
  }
}

screenEl.addEventListener('click', async (event) => {
  const el = event.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const action = el.dataset.action;
  unlockAudio();

  if (action === 'copy-link') {
    const roomId = state?.roomId || session?.roomId;
    if (!roomId) return;
    const ok = await copyText(roomLink(roomId));
    showToast(ok ? '邀请链接已复制' : '复制失败，请长按输入框复制');
    return;
  }

  if (action === 'create-solo') {
    startLocalSolo();
    return;
  }

  if (action === 'create-room') {
    if (actionLock) return;
    if (send({ type: 'create' })) actionLock = true;
    return;
  }

  if (action === 'candy-select') {
    if (!state?.game || state.game.phase !== 'setup' || state.game.you.ready) return;
    const index = Number(el.dataset.index);
    if (!Number.isInteger(index) || !localOrder) return;
    if (selectedIndex == null) {
      selectedIndex = index;
    } else if (selectedIndex === index) {
      selectedIndex = null;
    } else {
      const a = selectedIndex;
      [localOrder[a], localOrder[index]] = [localOrder[index], localOrder[a]];
      selectedIndex = null;
      localDirty = true;
    }
    render();
    return;
  }

  if (action === 'arrange-confirm') {
    if (actionLock || !localOrder) return;
    if (localMode) {
      selectedIndex = null;
      localSolo.arrange([...localOrder]);
      return;
    }
    if (send({ type: 'arrange', order: [...localOrder] })) {
      actionLock = true;
      selectedIndex = null;
    }
    return;
  }

  if (action === 'attack') {
    if (actionLock) return;
    if (localMode) {
      localSolo.attack(el.dataset.color);
      return;
    }
    if (send({ type: 'attack', color: el.dataset.color })) actionLock = true;
    return;
  }

  if (action === 'defend-none') {
    if (actionLock) return;
    if (localMode) {
      coverOpen = false;
      localSolo.defend({ type: 'none' });
      return;
    }
    if (send({ type: 'defend', trick: { type: 'none' } })) {
      actionLock = true;
      coverOpen = false;
    }
    return;
  }

  if (action === 'defend-trick') {
    if (actionLock) return;
    if (localMode) {
      coverOpen = false;
      localSolo.defend({ type: el.dataset.trick });
      return;
    }
    if (send({ type: 'defend', trick: { type: el.dataset.trick } })) {
      actionLock = true;
      coverOpen = false;
    }
    return;
  }

  if (action === 'cover-toggle') {
    coverOpen = !coverOpen;
    render();
    return;
  }

  if (action === 'defend-cover') {
    if (actionLock) return;
    if (localMode) {
      coverOpen = false;
      localSolo.defend({ type: 'cover', heard: el.dataset.heard });
      return;
    }
    if (send({ type: 'defend', trick: { type: 'cover', heard: el.dataset.heard } })) {
      actionLock = true;
      coverOpen = false;
    }
    return;
  }

  if (action === 'rematch') {
    if (actionLock) return;
    if (localMode) {
      localSolo.rematch();
      return;
    }
    if (send({ type: 'rematch' })) actionLock = true;
    return;
  }
});

render();
connect();
