import type { DiskStat, JobStatus, Unexcluded } from '../api/admin'

export const JOB_STATUS_LABELS: Record<JobStatus, string> = {
  queued: '排队中',
  running: '运行中',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
}

export const JOB_STATUSES = Object.keys(JOB_STATUS_LABELS) as JobStatus[]

export const PRIORITY_LABELS: Record<number, string> = {
  0: 'P0 抢救',
  1: 'P1 下载',
  2: 'P2 首次抓取',
  3: 'P3 周期刷新',
  4: 'P4 回填',
}

export const PRIORITIES = Object.keys(PRIORITY_LABELS).map(Number)

export const priorityLabel = (p: number): string => PRIORITY_LABELS[p] ?? `P${p}`
export const jobStatusLabel = (s: string): string => JOB_STATUS_LABELS[s as JobStatus] ?? s

export const canRetry = (s: JobStatus): boolean => s === 'failed' || s === 'cancelled'
export const canCancel = (s: JobStatus): boolean => s === 'queued' || s === 'running'

export const DISK_MIN_FREE_RATIO = 0.1
export const DISK_MIN_FREE_BYTES = 50 * 1024 ** 3

export function diskLow(disk: DiskStat): boolean {
  if (disk.low) return true
  if (disk.total === null || disk.free === null || disk.total <= 0) return false
  return disk.free / disk.total < DISK_MIN_FREE_RATIO || disk.free < DISK_MIN_FREE_BYTES
}

export function formatRate(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return '—'
  return `${(rate * 100).toFixed(1)}%`
}

export function rateClass(rate: number | null | undefined): string {
  if (rate === null || rate === undefined) return ''
  return rate < 0.7 ? 'danger' : rate < 0.95 ? 'warn' : 'ok'
}

export const CIRCUIT_LABELS: Record<string, string> = { closed: '正常', open: '已熔断', half_open: '试探恢复中' }

export const LOG_LEVELS = ['DEBUG', 'INFO', 'WARNING', 'ERROR', 'CRITICAL'] as const

export function localToIso(value: string): string | undefined {
  if (!value) return undefined
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

export const TOKEN_SCOPES = [
  { value: 'us:read', label: '只读（油猴脚本读取归档）' },
  { value: 'us:enqueue', label: '加入下载队列' },
] as const

export const unexcludedMessage = (label: string, result: Unexcluded): string =>
  result.rescue_job === null
    ? `已将「${label}」移出不再同步列表；它不在监控收藏夹中，再次收藏后会按普通流程归档`
    : `已将「${label}」移出不再同步列表，并加入抢救队列（任务 #${result.rescue_job}）`
