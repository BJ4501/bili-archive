import { describe, expect, it } from 'vitest';
import { rangeFrom, toSeries } from './series';

describe('statSeries', () => {
  it('turns ranges into a from bound', () => {
    const now = Date.UTC(2026, 9, 24);
    expect(rangeFrom('all', now)).toBeUndefined();
    expect(rangeFrom('7', now)).toBe('2026-10-17T00:00:00.000Z');
  });

  it('keeps null and missing values as gaps', () => {
    const items = [
      { captured_at: '2026-10-01T00:00:00Z', view: 1 },
      { captured_at: '2026-10-02T00:00:00Z', view: null },
      { captured_at: '2026-10-03T00:00:00Z' },
    ];
    const series = toSeries(items, 'view', '播放', (i: { view?: number | null }) => i.view);
    expect(series.points.map((p) => p.v)).toEqual([1, null, null]);
    expect(series.points[0]!.t).toBe(Date.UTC(2026, 9, 1));
  });
});
