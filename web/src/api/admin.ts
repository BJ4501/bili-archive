import { api, request } from './client';
import type { SubscriptionKind } from './types';

export type AccountMode = 'main' | 'alt';

/** B 站请求熔断状态；retry_in 是剩余等待秒数，供界面提示恢复时机。 */
export interface CircuitStatus {
  state: 'closed' | 'open' | 'half_open';
  reason: string | null;
  level: number;
  trips: number;
  open_until: number | null;
  retry_in: number;
  notice: string;
}

/** B 站账号与限流状态，不包含 Cookie 明文，与 Web 管理员会话独立。 */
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

/** 扫码票据；key 用于后续轮询，expires_in 以秒计。 */
export interface QrTicket {
  key: string;
  url: string;
  svg: string;
  expires_in: number;
}

export type QrState = 'waiting' | 'scanned' | 'expired' | 'success';

/** 扫码轮询结果；success 和 expired 均为停止自动轮询的终态。 */
export interface QrPoll {
  state: QrState;
  message: string | null;
}

/** 导入后的校验结果；保存成功仍可能有告警，不能等同于账号已登录。 */
export interface CookieResult {
  warnings: string[];
  status: BiliStatus;
}

/** 本地收藏夹配置及远端快照；listed 为 false 不等于删除本地归档。 */
export interface AdminFolder {
  media_id: number;
  title: string | null;
  owner_mid: number | null;
  monitored: boolean;
  quality_policy: string | null;
  full_comment_mode: boolean;
  since: string | null;
  effective_since: string | null;
  media_count: number | null;
  mtime: string | null;
  last_synced_at: string | null;
  items: number;
  archived_items: number;
  listed: boolean | null;
}

export interface AdminFolderList {
  mode: AccountMode;
  mid: number | null;
  target_mid: number | null;
  notices: string[];
  folders: AdminFolder[];
}

export interface AdminSubscription {
  id: number;
  kind: SubscriptionKind;
  mid: number;
  remote_id: number;
  title: string;
  monitored: boolean;
  since: string;
  quality_policy: string | null;
  full_comment_mode: boolean;
  item_count: number | null;
  last_synced_at: string | null;
  created_at: string;
  items: number;
}

export interface AdminSubscriptionList {
  logged_in: boolean;
  subscriptions: AdminSubscription[];
}

export interface NewSubscription {
  input: string;
  since: string;
  monitored: boolean;
}

export interface SubscriptionPatch {
  monitored?: boolean;
  since?: string;
  quality_policy?: string | null;
  full_comment_mode?: boolean;
}

export interface QueuedJob {
  id: number;
  status: string;
  priority: number;
}

/** 收藏夹更新可能同时入队同步或评论任务，回执与配置快照一并返回。 */
export type FolderResult = AdminFolder & { job?: QueuedJob; full_comment_jobs?: number };

export interface FolderPatch {
  monitored?: boolean;
  quality_policy?: string | null;
  full_comment_mode?: boolean;
  since?: string | null;
}

export type SettingsValues = Record<string, unknown>;

/** effective 为生效值，overrides 为数据库覆盖项，env 为环境默认值。 */
export interface SettingsState {
  effective: SettingsValues;
  overrides: SettingsValues;
  env: SettingsValues;
}

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

/** 后台任务快照；运行状态和租约由服务端维护，前端只提交重试或取消请求。 */
export interface Job {
  video_title?: string;
  video_bvid?: string;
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

/** 进程内累计接口指标；成功率可缺失，不应展示为 0%。 */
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

/** 磁盘状态与暂停阈值；容量以字节计，比例以 0～1 表示。 */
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

/** 运维总览快照；无 Worker 或未知库计数时保留 null 或缺失字段。 */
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

/** Token 列表只返回权限和状态，不返回可用于认证的明文。 */
export interface ApiToken {
  id: number;
  name: string;
  scopes: string[];
  created_at: string;
  revoked_at: string | null;
  active: boolean;
}

/** 仅创建响应包含明文 Token，不应写入浏览器持久化存储。 */
export type CreatedToken = ApiToken & { token: string };

/** 手动删除后留下的同步排除记录，与远端失效状态独立。 */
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

/** 移出排除列表的结果；rescue_job 为 null 时没有立即排入抢救任务。 */
export interface Unexcluded {
  aid: string;
  bvid: string;
  rescue_job: number | null;
}

const folderPath = (mediaId: number): string => `/api/folders/${mediaId}`;

/** 读取 B 站账号状态，不用于判断 Web 管理员是否已登录。 */
export const getBiliStatus = (signal?: AbortSignal) => api.get<BiliStatus>('/api/bili/status', {}, signal);

/** 切换账号工作模式；小号模式传目标 mid，主号模式传 null。 */
export const setAccountMode = (mode: AccountMode, targetMid: number | null) =>
  api.put<BiliStatus>('/api/bili/mode', { mode, target_mid: targetMid });

/** 创建新的扫码票据，调用方负责停止上一张票据的轮询。 */
export const createQrcode = () => api.post<QrTicket>('/api/bili/qrcode');

/** 单次查询扫码状态；轮询间隔、终止条件和取消信号由页面管理。 */
export const pollQrcode = (key: string, signal?: AbortSignal) =>
  api.get<QrPoll>(`/api/bili/qrcode/${encodeURIComponent(key)}/status`, {}, signal);

/** 保存凭证并返回校验状态；调用方需区分导入告警和请求失败。 */
export const importCookie = (cookie: string, refreshToken: string | null) =>
  api.post<CookieResult>('/api/bili/cookie', { cookie, refresh_token: refreshToken });

/** remote 为 true 时刷新 B 站列表，否则仅读取本地快照。 */
export const listFolders = (remote: boolean, signal?: AbortSignal) =>
  api.get<AdminFolderList>('/api/folders', { remote }, signal);

/** 添加收藏夹；启用监控时响应可能附带同步任务。 */
export const addFolder = (mediaId: number, monitored: boolean, since?: string) =>
  api.post<FolderResult>('/api/folders', { media_id: mediaId, monitored, ...(since ? { since } : {}) });

/** 部分更新收藏夹配置；quality_policy 为 null 时跟随全局策略。 */
export const patchFolder = (mediaId: number, patch: FolderPatch) => api.patch<FolderResult>(folderPath(mediaId), patch);

/** 提交同步任务，full 控制是否请求全量同步，响应不代表同步完成。 */
export const syncFolder = (mediaId: number, full: boolean) =>
  request<QueuedJob>(`${folderPath(mediaId)}/sync`, { method: 'POST', query: { full } });

const subscriptionPath = (id: number): string => `/api/subscriptions/${id}`;

/** 读取订阅配置和登录状态，不触发远端请求。 */
export const listSubscriptions = (signal?: AbortSignal) =>
  api.get<AdminSubscriptionList>('/api/subscriptions', {}, signal);

/** 添加订阅会读取一次远端名称；开启监控时响应附带同步任务。 */
export const addSubscription = (body: NewSubscription) =>
  api.post<AdminSubscription & { job?: QueuedJob }>('/api/subscriptions', body);

/** 部分更新订阅；提前起始时间或开启监控时响应可能附带任务。 */
export const patchSubscription = (id: number, patch: SubscriptionPatch) =>
  api.patch<AdminSubscription & { job?: QueuedJob; full_comment_jobs?: number }>(subscriptionPath(id), patch);

/** 删除订阅只停止监控，已归档视频保留。 */
export const deleteSubscription = (id: number) => api.delete<{ deleted: boolean }>(subscriptionPath(id));

/** 提交同步任务，响应不代表同步完成。 */
export const syncSubscription = (id: number) => api.post<QueuedJob>(`${subscriptionPath(id)}/sync`);

/** 一并读取生效值、覆盖项和环境默认值，供表单比较及恢复默认。 */
export const getSettings = (signal?: AbortSignal) => api.get<SettingsState>('/api/settings', {}, signal);

/** 仅提交变化字段；字段值为 null 时移除覆盖并恢复环境默认值。 */
export const putSettings = (changes: SettingsValues) => api.put<SettingsState>('/api/settings', changes);

/** 按状态、优先级及分页条件读取任务，同时返回队列计数。 */
export const listJobs = (query: Record<string, string | number | undefined>, signal?: AbortSignal) =>
  api.get<JobList>('/api/jobs', query, signal);

/** 请求将失败或取消的任务重新排队，是否允许重试由服务端最终校验。 */
export const retryJob = (id: number) => api.post<Job>(`/api/jobs/${id}/retry`);

/** 请求取消排队中或运行中的任务，调用方随后重读列表确认状态。 */
export const cancelJob = (id: number) => api.post<Job>(`/api/jobs/${id}/cancel`);

/** 按日志级别、起始时间和条数读取日志，不使用页码分页。 */
export const getLogs = (query: Record<string, string | number | undefined>, signal?: AbortSignal) =>
  api.get<{ items: LogEntry[] }>('/api/logs', query, signal);

/** 读取即时运维概况，历史趋势需另行请求 getOpsSeries。 */
export const getStats = (signal?: AbortSignal) => api.get<AdminStats>('/api/stats', {}, signal);

/** 历史运维采样；值可为标量或接口映射，null 保留为图表断点。 */
export interface OpsSeries {
  metrics: string[];
  items: { captured_at: string; values: Record<string, number | Record<string, number | null> | null> }[];
}

/** 一次读取多个历史指标，指标名以逗号传入并共享时间范围。 */
export const getOpsSeries = (metrics: string[], range: { from?: string; to?: string } = {}, signal?: AbortSignal) =>
  api.get<OpsSeries>('/api/stats/series', { metrics: metrics.join(','), ...range }, signal);

/** 读取 Token 元信息；已创建 Token 的明文不能通过列表重新获取。 */
export const listTokens = (signal?: AbortSignal) => api.get<{ items: ApiToken[] }>('/api/tokens', {}, signal);

/** 创建 Token 并一次性返回明文，页面需及时提示用户保存。 */
export const createToken = (name: string, scopes: string[]) => api.post<CreatedToken>('/api/tokens', { name, scopes });

/** 撤销后对应脚本凭证及签名链接失效，调用方应先确认操作。 */
export const revokeToken = (id: number) => api.delete<ApiToken>(`/api/tokens/${id}`);

/** 分页读取手动排除同步的视频，支持按标题或 BV 号筛选。 */
export const listSyncExclusions = (query: Record<string, string | number | undefined>, signal?: AbortSignal) =>
  api.get<SyncExclusionList>('/api/sync-exclusions', query, signal);

/** 解除手动排除；仍在监控收藏夹中的视频可能立即入队抢救。 */
export const removeSyncExclusion = (aid: string) =>
  api.delete<Unexcluded>(`/api/sync-exclusions/${encodeURIComponent(aid)}`);
