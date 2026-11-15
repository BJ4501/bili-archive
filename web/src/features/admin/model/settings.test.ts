import { describe, expect, it } from 'vitest';
import {
  SETTING_FIELDS,
  diffSettings,
  formatDuration,
  formatRatio,
  formatSize,
  parseCodecs,
  parseDuration,
  parseField,
  parseQualityPolicy,
  parseQuietHours,
  parseRatio,
  parseSize,
  toForm,
} from './settings';

const field = (key: string) => SETTING_FIELDS.find((f) => f.key === key)!;

const ENV = {
  poll_interval: '1800s',
  download_interval: '600s',
  download_concurrency: 1,
  bandwidth_limit: 0,
  quiet_hours: '',
  rate_limit_rps: 0.5,
  public_base_url: '',
  webhook_url: '',
  quality_policy: 'max:1080p',
  codec_preference: 'avc,hevc,av1',
  hdr: false,
  extra_audio: false,
  history_danmaku_enabled: true,
  disk_min_free_ratio: 0.1,
  disk_min_free_bytes: 50 * 1024 ** 3,
};

describe('duration', () => {
  it('parses unit strings and plain seconds', () => {
    expect(parseDuration('30m')).toEqual({ ok: true, value: 1800 });
    expect(parseDuration('1h 30m')).toEqual({ ok: true, value: 5400 });
    expect(parseDuration('1.5h')).toEqual({ ok: true, value: 5400 });
    expect(parseDuration('90')).toEqual({ ok: true, value: 90 });
    expect(parseDuration('600s')).toEqual({ ok: true, value: 600 });
  });

  it('rejects garbage', () => {
    for (const bad of ['', 'abc', '10x', 'm10', '-5m']) expect(parseDuration(bad).ok).toBe(false);
  });

  it('formats with the largest units', () => {
    expect(formatDuration(1800)).toBe('30m');
    expect(formatDuration(5400)).toBe('1h30m');
    expect(formatDuration(90061)).toBe('1d1h1m1s');
    expect(formatDuration(0)).toBe('0s');
  });

  it('enforces the poll interval minimum and serializes to seconds', () => {
    expect(parseField(field('poll_interval'), '5m')).toEqual({ ok: false, error: '不能小于 10m' });
    expect(parseField(field('poll_interval'), '1h')).toEqual({ ok: true, value: '3600s' });
    expect(parseField(field('download_interval'), '0')).toEqual({ ok: true, value: '0s' });
  });
});

describe('quiet hours', () => {
  it('normalizes windows', () => {
    expect(parseQuietHours('1:00-7:30, 23:00 - 02:00')).toEqual({ ok: true, value: '01:00-07:30,23:00-02:00' });
    expect(parseQuietHours('')).toEqual({ ok: true, value: '' });
    expect(parseQuietHours('01:00-07:00，12:00-13:00')).toEqual({ ok: true, value: '01:00-07:00,12:00-13:00' });
  });

  it('rejects malformed or out-of-range windows', () => {
    expect(parseQuietHours('1-7').ok).toBe(false);
    expect(parseQuietHours('24:00-07:00').ok).toBe(false);
    expect(parseQuietHours('01:60-07:00').ok).toBe(false);
    expect(parseQuietHours('01:00-07:00,bad').ok).toBe(false);
  });
});

describe('quality policy', () => {
  it('accepts best, known caps and qn numbers', () => {
    for (const good of ['best', 'max:1080p', 'MAX:4K', 'max:1080p+', 'max:80'])
      expect(parseQualityPolicy(good)).toEqual({ ok: true, value: good.toLowerCase() });
  });

  it('rejects unknown formats', () => {
    for (const bad of ['', 'max:', 'max:foo', '1080p', 'min:720p', 'best:1'])
      expect(parseQualityPolicy(bad).ok).toBe(false);
  });
});

describe('sizes and codecs', () => {
  it('parses byte rates like the backend', () => {
    expect(parseSize('0')).toEqual({ ok: true, value: 0 });
    expect(parseSize('5MB')).toEqual({ ok: true, value: 5 * 1024 ** 2 });
    expect(parseSize('500 KiB/s')).toEqual({ ok: true, value: 500 * 1024 });
    expect(parseSize('fast').ok).toBe(false);
    expect(formatSize(5 * 1024 ** 2)).toBe('5MB');
    expect(formatSize(1500)).toBe('1500');
    expect(parseSize('1.5T')).toEqual({ ok: true, value: 1.5 * 1024 ** 4 });
    expect(formatSize(50 * 1024 ** 3)).toBe('50GB');
    expect(formatSize(2 * 1024 ** 4)).toBe('2TB');
  });

  it('parses disk ratios as percent or fraction', () => {
    expect(parseRatio('10%')).toEqual({ ok: true, value: 0.1 });
    expect(parseRatio('0.05')).toEqual({ ok: true, value: 0.05 });
    expect(parseRatio('0')).toEqual({ ok: true, value: 0 });
    expect(parseRatio('150%').ok).toBe(false);
    expect(parseRatio('-1').ok).toBe(false);
    expect(formatRatio(0.1)).toBe('10%');
    expect(formatRatio(0.075)).toBe('7.5%');
  });

  it('validates codec lists', () => {
    expect(parseCodecs('HEVC, avc')).toEqual({ ok: true, value: 'hevc,avc' });
    expect(parseCodecs('').ok).toBe(false);
    expect(parseCodecs('avc,vp9').ok).toBe(false);
    expect(parseCodecs('avc,avc').ok).toBe(false);
  });
});

describe('diffSettings', () => {
  it('sends nothing for an untouched form', () => {
    expect(diffSettings(toForm(ENV), ENV)).toEqual({ changes: {}, errors: {} });
  });

  it('serializes only changed fields', () => {
    const form = {
      ...toForm(ENV),
      poll_interval: '0.5h',
      download_interval: '15m',
      bandwidth_limit: '2MB',
      quiet_hours: '1:00-7:00',
      quality_policy: 'BEST',
      download_concurrency: '2',
      rate_limit_rps: '0.25',
      hdr: true,
      history_danmaku_enabled: false,
      disk_min_free_ratio: '5%',
      disk_min_free_bytes: '100GB',
    };
    expect(diffSettings(form, ENV)).toEqual({
      changes: {
        download_interval: '900s',
        bandwidth_limit: 2 * 1024 ** 2,
        quiet_hours: '01:00-07:00',
        quality_policy: 'best',
        download_concurrency: 2,
        rate_limit_rps: 0.25,
        hdr: true,
        history_danmaku_enabled: false,
        disk_min_free_ratio: 0.05,
        disk_min_free_bytes: 100 * 1024 ** 3,
      },
      errors: {},
    });
  });

  it('collects validation errors per field', () => {
    const form = { ...toForm(ENV), download_concurrency: '0', rate_limit_rps: '0', webhook_url: 'ftp://x' };
    expect(Object.keys(diffSettings(form, ENV).errors).sort()).toEqual([
      'download_concurrency',
      'rate_limit_rps',
      'webhook_url',
    ]);
  });
});
