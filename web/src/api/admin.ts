import { api, request } from './client';

export type AccountMode = 'main' | 'alt';

export interface CircuitStatus {
  state: 'closed' | 'open' | 'half_open';
  reason: string | null;
  level: number;
  trips: number;
  open_until: number | null;
  retry_in: number;
  notice: string;
}

export interface BiliStatus {
  account_id: number;
  mode: AccountMode;
  status: 'logged_out' | 'active' | 'expired';
  logged_in: boolean;
  mid: number | null;
  target_mid: number | null;
  uname: string | null;
  vip: boolean | null;
  ua: string | null;
  auto_refresh: boolean;
  last_check_at: number | null;
  last_check_error: string | null;
  fingerprint: { activated: boolean; ticket_expires: number | null };
  wbi_keys_day: string | null;
  circuit: CircuitStatus;
  rate_limit_rps: number;
  notices: string[];
}

export interface QrTicket {
  key: string;
  url: string;
  svg: string;
  expires_in: number;
}

export type QrState = 'waiting' | 'scanned' | 'expired' | 'success';

export interface QrPoll {
  state: QrState;
  message: string | null;
}

export interface CookieResult {
  warnings: string[];
  status: BiliStatus;
}

export interface AdminFolder {
  media_id: number;
  title: string | null;
  owner_mid: number | null;
  monitored: boolean;
  quality_policy: string | null;
  full_comment_mode: boolean;
  media_count: number | null;
  mtime: string | null;
  last_synced_at: string | null;
  items: number;
  listed: boolean | null;
}

export interface AdminFolderList {
  mode: AccountMode;
  mid: number | null;
  target_mid: number | null;
  notices: string[];
  folders: AdminFolder[];
}

export interface QueuedJob {
  id: number;
  status: string;
  priority: number;
}

export type FolderResult = AdminFolder & { job?: QueuedJob; full_comment_jobs?: number };

export interface FolderPatch {
  monitored?: boolean;
  quality_policy?: string | null;
  full_comment_mode?: boolean;
}

export type SettingsValues = Record<string, unknown>;

export interface SettingsState {
  effective: SettingsValues;
  overrides: SettingsValues;
  env: SettingsValues;
}

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface Job {
  id: number;
  type: string;
  target: string;
  dedup_key: string;
  priority: number;
  sort_key: number;
  payload: Record<string, unknown>;
  status: JobStatus;
  attempts: number;
  next_run_at: string;
  lease_owner: string | null;
  lease_expires_at: string | null;
  error: string | null;
  created_at: string;
}

export interface JobList {
  items: Job[];
  total: number;
  page: number;
  page_size: number;
  counts: Record<string, Partial<Record<JobStatus, number>>>;
}

export interface LogEntry {
  ts: string;
  level: string;
  logger: string;
  message: string;
  extra?: Record<string, unknown>;
  exc?: string;
}

export interface EndpointStat {
  total: number;
  ok: number;
  api_error: number;
  http_error: number;
  risk: number;
  success_rate: number | null;
  last_code: number | null;
  last_at: number | null;
}

export interface DiskStat {
  total: number | null;
  free: number | null;
  low: boolean;
  min_free_ratio: number;
  min_free_bytes: number;
}

export interface AlertItem {
  kind: string;
  key: string;
  message: string;
  at: string;
  delivered: boolean;
}

export interface AdminStats {
  storage: { media_bytes: number; disk: DiskStat };
  library: {
    tracks: number;
    videos?: number;
    pages?: number;
    danmaku?: number;
    comments?: number;
    archive_status: Record<string, number>;
    remote_status: Record<string, number>;
  };
  queue: {
    by_priority: Record<string, Record<JobStatus, number>>;
    worker: { running: { id: number; type: string; priority: number }[]; paused: string[] } | null;
  };
  jobs: { by_type: Record<string, Record<string, number>>; failure_streak: number; last_error: string | null };
  endpoints: Record<string, EndpointStat>;
  circuit: CircuitStatus;
  rate_limit: { rps: number; waiting: number };
  alerts: AlertItem[];
}

export interface ApiToken {
  id: number;
  name: string;
  scopes: string[];
  created_at: string;
  revoked_at: string | null;
  active: boolean;
}

export type CreatedToken = ApiToken & { token: string };

export interface SyncExclusion {
  aid: string;
  bvid: string;
  title: string | null;
  reason: string;
  created_at: string;
}

export interface SyncExclusionList {
  total: number;
  page: number;
  page_size: number;
  items: SyncExclusion[];
}

export interface Unexcluded {
  aid: string;
  bvid: string;
  rescue_job: number | null;
}

const folderPath = (mediaId: number): string => `/api/folders/${mediaId}`;

export const getBiliStatus = (signal?: AbortSignal) => api.get<BiliStatus>('/api/bili/status', {}, signal);
export const setAccountMode = (mode: AccountMode, targetMid: number | null) =>
  api.put<BiliStatus>('/api/bili/mode', { mode, target_mid: targetMid });
export const createQrcode = () => api.post<QrTicket>('/api/bili/qrcode');
export const pollQrcode = (key: string, signal?: AbortSignal) =>
  api.get<QrPoll>(`/api/bili/qrcode/${encodeURIComponent(key)}/status`, {}, signal);
export const importCookie = (cookie: string, refreshToken: string | null) =>
  api.post<CookieResult>('/api/bili/cookie', { cookie, refresh_token: refreshToken });

export const listFolders = (remote: boolean, signal?: AbortSignal) =>
  api.get<AdminFolderList>('/api/folders', { remote }, signal);
export const addFolder = (mediaId: number, monitored: boolean) =>
  api.post<FolderResult>('/api/folders', { media_id: mediaId, monitored });
export const patchFolder = (mediaId: number, patch: FolderPatch) => api.patch<FolderResult>(folderPath(mediaId), patch);
export const syncFolder = (mediaId: number, full: boolean) =>
  request<QueuedJob>(`${folderPath(mediaId)}/sync`, { method: 'POST', query: { full } });

export const getSettings = (signal?: AbortSignal) => api.get<SettingsState>('/api/settings', {}, signal);
export const putSettings = (changes: SettingsValues) => api.put<SettingsState>('/api/settings', changes);

export const listJobs = (query: Record<string, string | number | undefined>, signal?: AbortSignal) =>
  api.get<JobList>('/api/jobs', query, signal);
export const retryJob = (id: number) => api.post<Job>(`/api/jobs/${id}/retry`);
export const cancelJob = (id: number) => api.post<Job>(`/api/jobs/${id}/cancel`);

export const getLogs = (query: Record<string, string | number | undefined>, signal?: AbortSignal) =>
  api.get<{ items: LogEntry[] }>('/api/logs', query, signal);

export const getStats = (signal?: AbortSignal) => api.get<AdminStats>('/api/stats', {}, signal);

export interface OpsSeries {
  metrics: string[];
  items: { captured_at: string; values: Record<string, number | Record<string, number | null> | null> }[];
}

export const getOpsSeries = (metrics: string[], range: { from?: string; to?: string } = {}, signal?: AbortSignal) =>
  api.get<OpsSeries>('/api/stats/series', { metrics: metrics.join(','), ...range }, signal);

export const listTokens = (signal?: AbortSignal) => api.get<{ items: ApiToken[] }>('/api/tokens', {}, signal);
export const createToken = (name: string, scopes: string[]) => api.post<CreatedToken>('/api/tokens', { name, scopes });
export const revokeToken = (id: number) => api.delete<ApiToken>(`/api/tokens/${id}`);

export const listSyncExclusions = (query: Record<string, string | number | undefined>, signal?: AbortSignal) =>
  api.get<SyncExclusionList>('/api/sync-exclusions', query, signal);
export const removeSyncExclusion = (aid: string) =>
  api.delete<Unexcluded>(`/api/sync-exclusions/${encodeURIComponent(aid)}`);
