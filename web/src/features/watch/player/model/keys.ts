export type PlayerAction =
  'toggle-play' | 'seek-back' | 'seek-forward' | 'volume-up' | 'volume-down' | 'fullscreen' | 'toggle-danmaku';

export const SEEK_STEP = 5;
export const VOLUME_STEP = 0.1;

const KEYS: Record<string, PlayerAction> = {
  ' ': 'toggle-play',
  ArrowLeft: 'seek-back',
  ArrowRight: 'seek-forward',
  ArrowUp: 'volume-up',
  ArrowDown: 'volume-down',
  f: 'fullscreen',
  F: 'fullscreen',
  d: 'toggle-danmaku',
  D: 'toggle-danmaku',
};

const TYPING_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
const CLICKABLE_TAGS = new Set(['BUTTON', 'A', 'SUMMARY']);

interface KeyInput {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

interface TargetInfo {
  tagName: string;
  isContentEditable: boolean;
}

/** 不抢占系统组合键和输入控件；按钮、链接上的空格保留原生激活行为。 */
export function keyAction(event: KeyInput, target: TargetInfo | null): PlayerAction | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (target && (TYPING_TAGS.has(target.tagName) || target.isContentEditable)) return null;

  const action = KEYS[event.key] ?? null;
  if (action === 'toggle-play' && target && CLICKABLE_TAGS.has(target.tagName)) return null;

  return action;
}

/** 音量限制在 0～1，并消除连续按键增减产生的浮点尾差。 */
export const clampVolume = (value: number): number => Math.round(Math.min(1, Math.max(0, value)) * 100) / 100;
