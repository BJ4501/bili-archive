import type { OpsSeries } from '@/api/admin';
import { PRIORITIES, priorityLabel } from './jobs';
import { formatRate } from './stats';
import type { Series } from '@/shared/ui/charts/model';
import { formatBytes, formatCount } from '@/shared/lib/format';
import { toSeries } from '@/shared/ui/charts/series';

export interface MetricOption {
  value: string;
  label: string;
  format: (value: number) => string;
}

export const LIBRARY_METRICS: MetricOption[] = [
  { value: 'videos', label: '视频', format: formatCount },
  { value: 'danmaku', label: '弹幕', format: formatCount },
  { value: 'comments', label: '评论', format: formatCount },
  { value: 'media_bytes', label: '媒体占用', format: formatBytes },
  { value: 'disk_free_bytes', label: '磁盘剩余', format: formatBytes },
];

export const QUEUE_METRICS = PRIORITIES.map((p) => `queue_by_priority.${p}`);

export const ENDPOINTS = 'endpoint_success';

export const formatPercent = (value: number): string => formatRate(value);

export const OPS_METRICS = [...LIBRARY_METRICS.map((m) => m.value), ...QUEUE_METRICS, ENDPOINTS];

type Sample = OpsSeries['items'][number];

const scalar = (value: unknown): number | null => (typeof value === 'number' ? value : null);

const endpointRates = (item: Sample): Record<string, number | null> => {
  const value = item.values[ENDPOINTS];
  return value && typeof value === 'object' ? value : {};
};

/** 将标量指标转为曲线，缺失值或非标量值保留为断点。 */
export function metricSeries(data: OpsSeries | null, metric: string, label: string): Series {
  return toSeries(data?.items ?? [], metric, label, (item) => scalar(item.values[metric]));
}

/** 合并即时与历史接口名，保留当前进程尚未调用但历史中有记录的接口。 */
export function endpointNames(data: OpsSeries | null, live: string[] = []): string[] {
  const sampled = (data?.items ?? []).flatMap((item) => Object.keys(endpointRates(item)));
  return [...new Set([...live, ...sampled])].sort();
}

/** 从每次采样的接口映射取值，缺失的成功率不补成零。 */
export function endpointSeries(data: OpsSeries | null, endpoint: string): Series {
  return toSeries(data?.items ?? [], endpoint, '成功率', (item) => scalar(endpointRates(item)[endpoint]));
}

/** 按固定优先级顺序生成序列，保持图例和颜色在刷新前后对应同一级别。 */
export function queueSeries(data: OpsSeries | null): Series[] {
  return PRIORITIES.map((p) => metricSeries(data, `queue_by_priority.${p}`, priorityLabel(p)));
}
