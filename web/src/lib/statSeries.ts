import type { Point, Series } from './charts/lineChart'

export const RANGES = [
  { value: 'all', label: '全部' },
  { value: '30', label: '近 30 天' },
  { value: '7', label: '近 7 天' },
] as const

export function rangeFrom(range: string, now: number = Date.now()): string | undefined {
  const days = Number(range)
  return Number.isFinite(days) && days > 0 ? new Date(now - days * 86_400_000).toISOString() : undefined
}

export function toSeries<T extends { captured_at: string }>(
  items: T[],
  key: string,
  label: string,
  pick: (item: T) => number | null | undefined,
): Series {
  const points: Point[] = items.map((item) => ({ t: Date.parse(item.captured_at), v: pick(item) ?? null }))
  return { key, label, points }
}
