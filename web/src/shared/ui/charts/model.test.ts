import { describe, expect, it } from 'vitest';
import { extent, formatTick, linePath, nearest, niceTicks, scale, segments, timeline, valueAt } from './model';

const series = [
  {
    key: 'view',
    label: '播放',
    points: [
      { t: 0, v: 10 },
      { t: 10, v: null },
      { t: 20, v: 30 },
      { t: 30, v: 40 },
    ],
  },
  { key: 'like', label: '点赞', points: [{ t: 5, v: 2 }] },
];

describe('lineChart', () => {
  it('measures non-null values over all timestamps', () => {
    expect(extent(series)).toEqual({ t0: 0, t1: 30, v0: 2, v1: 40 });
    expect(extent([{ key: 'x', label: 'x', points: [{ t: 1, v: null }] }])).toBeNull();
  });

  it('splits lines at nulls instead of filling zeros', () => {
    expect(segments(series[0]!.points)).toEqual([
      [{ t: 0, v: 10 }],
      [
        { t: 20, v: 30 },
        { t: 30, v: 40 },
      ],
    ]);
  });

  it('builds nice ticks covering the range', () => {
    expect(niceTicks(3, 97)).toEqual([0, 50, 100]);
    expect(niceTicks(0, 40, 4)).toEqual([0, 10, 20, 30, 40]);
    const flat = niceTicks(5, 5);
    expect(flat[0]).toBeLessThan(5);
    expect(flat[flat.length - 1]).toBeGreaterThan(5);
  });

  it('maps values to pixels and draws paths', () => {
    const x = scale([0, 10], [0, 100]);
    const y = scale([0, 10], [100, 0]);
    expect(x(5)).toBe(50);
    expect(scale([1, 1], [0, 100])(1)).toBe(50);
    expect(
      linePath(
        [
          { t: 0, v: 0 },
          { t: 10, v: 10 },
        ],
        x,
        y,
      ),
    ).toBe('M0.0,100.0L100.0,0.0');
  });

  it('finds the hovered timestamp and its values', () => {
    const times = timeline(series);
    expect(times).toEqual([0, 5, 10, 20, 30]);
    expect(times[nearest(times, 17)]).toBe(20);
    expect(valueAt(series[0]!, 10)).toBeNull();
    expect(valueAt(series[1]!, 20)).toBeNull();
  });

  it('labels hours for short spans and days otherwise', () => {
    const t = new Date(2026, 9, 24, 8, 5).getTime();
    expect(formatTick(t, 3_600_000)).toBe('08:05');
    expect(formatTick(t, 10 * 86_400_000)).toBe('10-24');
  });
});
