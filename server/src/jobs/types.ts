import type { JsonObject } from '../shared/json.js';

export const JOB_TYPES = [
  'rescue',
  'download',
  'danmaku',
  'comment',
  'meta_refresh',
  'quality_probe',
  'folder_sync',
  'subscription_sync',
  'danmaku_history',
  'comment_full',
] as const;
export const JOB_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;
// P0 抢救与同步，P1 下载，P2 首次抓取，P3 定期刷新，P4 分批回填；数值越小越优先。
export const PRIORITIES = [0, 1, 2, 3, 4] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** 入队请求默认按 type:target 去重，sort_key 只决定同优先级内的先后。 */
export interface JobRequest {
  type: string;
  target: string;
  priority: number;
  payload?: JsonObject;
  dedup_key?: string;
  run_at?: string;
  sort_key?: number | bigint;
}

/** 持久化任务状态，attempts 在领取时递增，租约 owner 用于校验执行者的结算权限。 */
export type JobView = {
  id: bigint;
  video_title?: string;
  video_bvid?: string;
  type: string;
  target: string;
  dedup_key: string;
  priority: number;
  sort_key: bigint;
  payload: JsonObject;
  status: JobStatus;
  attempts: number;
  next_run_at: string;
  lease_owner: string | null;
  lease_expires_at: string | null;
  error: string | null;
  created_at: string;
};

export interface JobFilter {
  statuses?: readonly JobStatus[];
  priority?: number;
  job_type?: string;
  q?: string;
  include_video?: boolean;
  limit?: number;
  offset?: number;
}

/** 领取筛选独立于业务门控，Worker 将暂停条件转换为排除类型或优先级。 */
export interface ClaimOptions {
  limit?: number;
  priorities?: readonly number[];
  exclude_priorities?: readonly number[];
  exclude_types?: readonly string[];
}

/** 手动重试与同去重键的活跃任务冲突，不能同时恢复两个执行实例。 */
export class JobConflictError extends Error {
  constructor(
    readonly dedup_key: string,
    readonly active_id: bigint,
  ) {
    super(`active job ${active_id} already exists for ${dedup_key}`);
  }
}

/** 延期而非失败：重新排队到指定时间，并退还本次领取消耗的尝试次数。 */
export class DeferJob extends Error {
  constructor(
    readonly until: string,
    readonly reason: string,
  ) {
    super(reason);
  }
}

/** 不可通过自动重试恢复的业务失败，Worker 直接结算为 failed。 */
export class PermanentJobError extends Error {}

// 同优先级按来源划分负值区段，区段内可减去收藏秒数，让较新收藏先执行。
export const FOLDER_SYNC = -4 * 10 ** 10,
  SUBSCRIPTION_SYNC = -35 * 10 ** 9,
  MANUAL = -3 * 10 ** 10,
  SUSPECT = -2 * 10 ** 10,
  NORMAL = -(10 ** 10);
