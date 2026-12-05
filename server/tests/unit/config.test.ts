import { describe, expect, it } from 'vitest';
import {
  loadSettings,
  parseCodecs,
  parseDuration,
  parseQuietHours,
  parseRuntime,
  parseSize,
  quietContains,
  serializeRuntime,
} from '../../src/config/settings.js';

describe('existing settings and environment behavior', () => {
  it.each([
    ['30m', 1800],
    ['1h30m', 5400],
    ['1.5d', 129600],
    [' 10 m ', 600],
    [0.5, 0.5],
  ])('parses duration %s', (input, expected) => expect(parseDuration(input)).toBe(expected));
  it.each([
    ['50G', 50 * 1024 ** 3],
    ['1.5MiB/s', 1572864],
    ['5 K', 5120],
    [0, 0],
  ])('parses byte size %s', (input, expected) => expect(parseSize(input)).toBe(expected));
  it('preserves defaults, env case-insensitivity and boolean coercion', () => {
    const settings = loadSettings({ app_secret_key: 'synthetic-settings-secret', HDR: 'false', EXTRA_AUDIO: 'yes' });
    expect(settings.hdr).toBe(false);
    expect(settings.extra_audio).toBe(true);
    expect(settings.poll_interval).toBe(1800);
    expect(settings.download_concurrency).toBe(1);
    expect(settings.cors_origins).toEqual(['https://www.bilibili.com']);
    expect(settings.db_path).toBe('/config/app.db');
    expect(settings.admin_password).toBeNull();
    expect(serializeRuntime(settings)).not.toHaveProperty('app_secret_key');
    expect(serializeRuntime(settings)).not.toHaveProperty('admin_password');
    expect(() => loadSettings({ APP_SECRET_KEY: 'changeme' })).toThrow();
    expect(() => loadSettings({ APP_SECRET_KEY: '😀'.repeat(8) })).toThrow();
  });
  it('keeps override validation and serialized forms', () => {
    const defaults = parseRuntime({});
    expect(() => parseRuntime({ poll_interval: '5m' })).toThrow('10 minutes');
    expect(() => parseRuntime({ download_concurrency: 0 })).toThrow();
    expect(() => parseRuntime({ rate_limit_rps: 0 })).toThrow();
    expect(() => parseRuntime({ quality_policy: '1080p' })).toThrow();
    expect(serializeRuntime(parseRuntime({ ...defaults, public_base_url: ' http://localhost:8686/ ' }))).toMatchObject({
      poll_interval: '1800s',
      codec_preference: 'avc,hevc,av1',
      public_base_url: 'http://localhost:8686',
    });
    expect(parseCodecs(' HEVC, avc,hevc ')).toEqual(['hevc', 'avc', 'hevc']);
  });
  it('handles overnight and empty quiet-hour windows', () => {
    const [window] = parseQuietHours('23:00-07:00');
    expect(quietContains(window!, 23 * 3600)).toBe(true);
    expect(quietContains(window!, 6 * 3600)).toBe(true);
    expect(quietContains(window!, 7 * 3600)).toBe(false);
    expect(parseQuietHours('')).toEqual([]);
    expect(() => parseQuietHours('25:00-00:00')).toThrow();
  });

  it('disables API docs by default in production unless explicitly enabled', () => {
    const base = { APP_SECRET_KEY: '0123456789abcdef' };
    expect(loadSettings(base).api_docs_enabled).toBe(true);
    expect(loadSettings({ ...base, NODE_ENV: 'production' }).api_docs_enabled).toBe(false);
    expect(loadSettings({ ...base, NODE_ENV: 'production', API_DOCS_ENABLED: 'true' }).api_docs_enabled).toBe(true);
  });

  it('parses and validates favorite_since', () => {
    expect(parseRuntime({}).favorite_since).toBe('');
    expect(parseRuntime({ favorite_since: '2026-11-05' }).favorite_since).toBe('2026-11-05T00:00:00Z');
    expect(parseRuntime({ favorite_since: '2026-11-05T08:00:00+08:00' }).favorite_since).toBe('2026-11-05T00:00:00Z');
    expect(parseRuntime({ favorite_since: '   ' }).favorite_since).toBe('');
    expect(() => parseRuntime({ favorite_since: 'not-a-date' })).toThrow('favorite_since');
  });
});
