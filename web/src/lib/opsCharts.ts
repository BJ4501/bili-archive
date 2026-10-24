import type { OpsSeries } from '../api/admin'
import { PRIORITIES, formatRate, priorityLabel } from './admin'
import type { Series } from './charts/lineChart'
import { formatBytes, formatCount } from './format'
import { toSeries } from './statSeries'

export interface MetricOption {
  value: string
  label: string
  format: (value: number) => string
}

export const LIBRARY_METRICS: MetricOption[] = [
  { value: 'videos', label: '视频', format: formatCount },
  { value: 'danmaku', label: '弹幕', format: formatCount },
  { value: 'comments', label: '评论', format: formatCount },
  { value: 'media_bytes', label: '媒体占用', format: formatBytes },
  { value: 'disk_free_bytes', label: '磁盘剩余', format: formatBytes },
]

export const QUEUE_METRICS = PRIORITIES.map((p) => `queue_by_priority.${p}`)

export const endpointMetric = (endpoint: string): string => `endpoint_success.${endpoint}`

export const formatPercent = (value: number): string => formatRate(value)

export function opsMetrics(endpoints: string[]): string[] {
  return [...LIBRARY_METRICS.map((m) => m.value), ...QUEUE_METRICS, ...endpoints.map(endpointMetric)]
}

export function metricSeries(data: OpsSeries | null, metric: string, label: string): Series {
  return toSeries(data?.items ?? [], metric, label, (item) => item.values[metric])
}

export function queueSeries(data: OpsSeries | null): Series[] {
  return PRIORITIES.map((p) => metricSeries(data, `queue_by_priority.${p}`, priorityLabel(p)))
}
