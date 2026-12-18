export const COLORS = [
  { id: 'red', name: '红', hex: '#ff5d5d' },
  { id: 'orange', name: '橙', hex: '#ff9f43' },
  { id: 'yellow', name: '黄', hex: '#ffd93d' },
  { id: 'green', name: '绿', hex: '#3ecf8e' },
  { id: 'blue', name: '蓝', hex: '#4aa8ff' },
  { id: 'purple', name: '紫', hex: '#b06bff' },
];

export const COLOR_IDS = COLORS.map((c) => c.id);
export const COLOR_NAMES = Object.fromEntries(COLORS.map((c) => [c.id, c.name]));

export const BAG_COUNTS = Object.fromEntries(COLOR_IDS.map((id) => [id, 20]));

export const HAND_SIZE = 18;
export const MIN_COLORS = 2;
export const TOKENS = 2;

export const TIERS = ['none', 'light', 'some', 'many'];
export const HEARD_RESULTS = ['none', 'light', 'some', 'many', 'blurry'];

export const TIER_LABELS = {
  none: '无声',
  light: '轻响',
  some: '一些',
  many: '很多',
  blurry: '模糊',
};

export const TRICK_LABELS = {
  none: '正常',
  hide: '藏声',
  fake: '假声',
  cover: '掩盖',
};

export const DEFAULT_CONFIG = {
  bag: BAG_COUNTS,
  handSize: HAND_SIZE,
  minColors: MIN_COLORS,
  tokens: TOKENS,
  tierThresholds: { lightMax: 2, someMax: 5 },
  firstAttacker: null,
};
