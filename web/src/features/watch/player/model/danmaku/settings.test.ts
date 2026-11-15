import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, SETTINGS_KEY, loadSettings, normalizeSettings, saveSettings } from './settings';

const memory = (initial: Record<string, string> = {}) => {
  const data = new Map(Object.entries(initial));
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
};

describe('danmaku settings', () => {
  it('falls back to defaults and clamps invalid values', () => {
    expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(
      normalizeSettings({ enabled: 'no', opacity: 5, area: 0.3, density: -1, fontScale: 9, blocked: ['a', 1, ' '] }),
    ).toMatchObject({ enabled: true, opacity: 1, area: 0.5, density: 0, fontScale: 2, blocked: ['a'] });
  });

  it('round-trips through storage and survives corrupt JSON', () => {
    const store = memory({ [SETTINGS_KEY]: '{bad' });
    expect(loadSettings(store)).toEqual(DEFAULT_SETTINGS);
    saveSettings(store, { ...DEFAULT_SETTINGS, enabled: false, area: 1, blocked: ['/x/'] });
    expect(loadSettings(store)).toMatchObject({ enabled: false, area: 1, blocked: ['/x/'] });
  });
});
