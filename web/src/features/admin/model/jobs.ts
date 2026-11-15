import type { JobStatus } from '@/api/admin';

export const JOB_STATUS_LABELS: Record<JobStatus, string> = {
  queued: '排队中',
  running: '运行中',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

export const JOB_STATUSES = Object.keys(JOB_STATUS_LABELS) as JobStatus[];

/** 编号沿用服务端 P0～P4 调度层级，前端只负责显示和筛选。 */
export const PRIORITY_LABELS: Record<number, string> = {
  0: 'P0 抢救',
  1: 'P1 下载',
  2: 'P2 首次抓取',
  3: 'P3 周期刷新',
  4: 'P4 回填',
};

export const PRIORITIES = Object.keys(PRIORITY_LABELS).map(Number);

export const priorityLabel = (p: number): string => PRIORITY_LABELS[p] ?? `P${p}`;
export const jobStatusLabel = (s: string): string => JOB_STATUS_LABELS[s as JobStatus] ?? s;

export const canRetry = (s: JobStatus): boolean => s === 'failed' || s === 'cancelled';
export const canCancel = (s: JobStatus): boolean => s === 'queued' || s === 'running';
