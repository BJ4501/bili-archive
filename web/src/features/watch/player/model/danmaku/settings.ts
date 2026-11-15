export const DISPLAY_AREAS = [0.25, 0.5, 1] as const;
export type DisplayArea = (typeof DISPLAY_AREAS)[number];

export interface DanmakuSettings {
  enabled: boolean;
  opacity: number;
  area: DisplayArea;
  density: number;
  fontScale: number;
  showScroll: boolean;
  showTop: boolean;
  showBottom: boolean;
  blocked: string[];
}

export const SETTINGS_KEY = 'bili-archive.danmaku';

export const DEFAULT_SETTINGS: DanmakuSettings = {
  enabled: true,
  opacity: 0.9,
  area: 0.5,
  density: 1,
  fontScale: 1,
  showScroll: true,
  showTop: true,
  showBottom: true,
  blocked: [],
};

const clamp = (value: unknown, min: number, max: number, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;

const bool = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback);

export function normalizeSettings(raw: unknown): DanmakuSettings {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof DanmakuSettings, unknown>>;
  const d = DEFAULT_SETTINGS;
  return {
    enabled: bool(value.enabled, d.enabled),
    opacity: clamp(value.opacity, 0.1, 1, d.opacity),
    area: DISPLAY_AREAS.find((a) => a === value.area) ?? d.area,
    density: clamp(value.density, 0, 1, d.density),
    fontScale: clamp(value.fontScale, 0.5, 2, d.fontScale),
    showScroll: bool(value.showScroll, d.showScroll),
    showTop: bool(value.showTop, d.showTop),
    showBottom: bool(value.showBottom, d.showBottom),
    blocked: Array.isArray(value.blocked)
      ? value.blocked.filter((r): r is string => typeof r === 'string' && r.trim() !== '').slice(0, 200)
      : [...d.blocked],
  };
}

type KeyValueStore = Pick<Storage, 'getItem' | 'setItem'>;

export function loadSettings(store: KeyValueStore): DanmakuSettings {
  try {
    return normalizeSettings(JSON.parse(store.getItem(SETTINGS_KEY) ?? 'null'));
  } catch {
    return normalizeSettings(null);
  }
}

export function saveSettings(store: KeyValueStore, settings: DanmakuSettings): void {
  try {
    store.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // storage full or disabled: settings stay in memory
  }
}
