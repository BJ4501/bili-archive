import type { Point, Series } from './model';

export const RANGES = [
  { value: 'all', label: '全部' },
  { value: '30', label: '近 30 天' },
  { value: '7', label: '近 7 天' },
] as const;

/** 按滚动的 24 小时计算起点，非正数或 all 表示不限范围，不按本地自然日取整。 */
export function rangeFrom(range: string, now: number = Date.now()): string | undefined {
  const days = Number(range);
  return Number.isFinite(days) && days > 0 ? new Date(now - days * 86_400_000).toISOString() : undefined;
}

/** 保留采样顺序和真实的零；缺失指标转为 null，供图表断线显示。 */
export function toSeries<T extends { captured_at: string }>(
  items: T[],
  key: string,
  label: string,
  pick: (item: T) => number | null | undefined,
): Series {
  const points: Point[] = items.map((item) => ({ t: Date.parse(item.captured_at), v: pick(item) ?? null }));
  return { key, label, points };
}
