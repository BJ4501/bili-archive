import { describe, expect, it } from 'vitest';
import { formatBytes, formatCount, formatDate, formatDateTime, formatDuration, formatUnixTime } from './format';
import { archiveLabel, codecLabel, qualityLabel, remoteLabel } from '@/shared/model/video';

describe('formatBytes', () => {
  it.each([
    [0, '0 B'],
    [1023, '1023 B'],
    [1536, '1.5 KB'],
    [5 * 1024 ** 3, '5.0 GB'],
    [null, '—'],
    [-1, '—'],
    [Number.NaN, '—'],
  ])('%j -> %s', (input, expected) => {
    expect(formatBytes(input)).toBe(expected);
  });
});

describe('formatDuration', () => {
  it.each([
    [0, '0:00'],
    [4, '0:04'],
    [764, '12:44'],
    [3600, '1:00:00'],
    [3725.9, '1:02:05'],
    [null, '—'],
    [-3, '—'],
  ])('%j -> %s', (input, expected) => {
    expect(formatDuration(input)).toBe(expected);
  });
});

describe('formatDate / formatDateTime', () => {
  it('renders local time', () => {
    const iso = new Date(2026, 0, 5, 8, 7).toISOString();
    expect(formatDate(iso)).toBe('2026-01-05');
    expect(formatDateTime(iso)).toBe('2026-01-05 08:07');
    expect(formatUnixTime(Date.parse(iso) / 1000)).toBe('2026-01-05 08:07');
    expect(formatUnixTime(null)).toBe('—');
  });

  it.each([null, undefined, '', 'not a date'])('%j -> —', (input) => {
    expect(formatDate(input)).toBe('—');
    expect(formatDateTime(input)).toBe('—');
  });
});

describe('formatCount', () => {
  it.each([
    [0, '0'],
    [9999, '9999'],
    [10000, '1万'],
    [12345, '1.2万'],
    [123456789, '1.2亿'],
    [null, '—'],
  ])('%j -> %s', (input, expected) => {
    expect(formatCount(input)).toBe(expected);
  });
});

describe('labels', () => {
  it('maps known values and passes unknown ones through', () => {
    expect(remoteLabel('deleted')).toBe('已删除');
    expect(remoteLabel('mystery')).toBe('mystery');
    expect(archiveLabel('partial')).toBe('部分归档');
    expect(qualityLabel(80)).toBe('1080P');
    expect(qualityLabel(999)).toBe('qn999');
    expect(codecLabel(12, 'hvc1.1.6.L60.90')).toBe('HEVC');
    expect(codecLabel(99, 'vp09')).toBe('vp09');
  });
});
