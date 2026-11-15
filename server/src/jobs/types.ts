import type { JsonObject } from '../shared/json.js';

export const JOB_TYPES = [
  'rescue',
  'download',
  'danmaku',
  'comment',
  'meta_refresh',
  'quality_probe',
  'folder_sync',
  'danmaku_history',
  'comment_full',
] as const;
export const JOB_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;
export const PRIORITIES = [0, 1, 2, 3, 4] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export interface JobRequest {
  type: string;
  target: string;
  priority: number;
  payload?: JsonObject;
  dedup_key?: string;
  run_at?: string;
  sort_key?: number | bigint;
}
export type JobView = {
  id: bigint;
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
  limit?: number;
  offset?: number;
}
export interface ClaimOptions {
  limit?: number;
  priorities?: readonly number[];
  exclude_priorities?: readonly number[];
  exclude_types?: readonly string[];
}
export class JobConflictError extends Error {
  constructor(
    readonly dedup_key: string,
    readonly active_id: bigint,
  ) {
    super(`active job ${active_id} already exists for ${dedup_key}`);
  }
}
export class DeferJob extends Error {
  constructor(
    readonly until: string,
    readonly reason: string,
  ) {
    super(reason);
  }
}
export class PermanentJobError extends Error {}
export const FOLDER_SYNC = -4 * 10 ** 10,
  MANUAL = -3 * 10 ** 10,
  SUSPECT = -2 * 10 ** 10,
  NORMAL = -(10 ** 10);
