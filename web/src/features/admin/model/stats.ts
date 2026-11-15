import type { DiskStat } from '@/api/admin';
import { formatRatio, formatSize } from './settings';

export const diskThresholdText = (disk: DiskStat): string =>
  `低于 ${formatRatio(disk.min_free_ratio)} 或 ${formatSize(disk.min_free_bytes)}`;

export function formatRate(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return '—';
  return `${(rate * 100).toFixed(1)}%`;
}

/** 70% 和 95% 仅划分界面告警颜色，不参与服务端熔断决策。 */
export function rateClass(rate: number | null | undefined): string {
  if (rate === null || rate === undefined) return '';

  return rate < 0.7 ? 'danger' : rate < 0.95 ? 'warn' : 'ok';
}

export const CIRCUIT_LABELS: Record<string, string> = { closed: '正常', open: '已熔断', half_open: '试探恢复中' };
