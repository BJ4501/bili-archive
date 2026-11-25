import { api, request } from './client';
import type { DeleteResult, FolderList, JobAck, StatSeries, SubscriptionList, VideoDetail, VideoList } from './types';

type Query = Record<string, string | number | null | undefined>;

const videoPath = (bvid: string): string => `/api/videos/${encodeURIComponent(bvid)}`;

/** 按调用方规范化的筛选与分页条件读取本地视频库。 */
export const listVideos = (query: Query, signal?: AbortSignal) => api.get<VideoList>('/api/videos', query, signal);

/** 读取归档详情，包含元数据快照及历史分 P；请求错误沿用客户端约定。 */
export const getVideo = (bvid: string, signal?: AbortSignal) => api.get<VideoDetail>(videoPath(bvid), {}, signal);

/** 按采样时间范围读取统计快照，缺失指标保留 null。 */
export const getStatSeries = (bvid: string, range: { from?: string; to?: string } = {}, signal?: AbortSignal) =>
  api.get<StatSeries>(`${videoPath(bvid)}/stats/series`, range, signal);

/** 仅读取本地收藏夹快照，不触发 B 站列表刷新。 */
export const listLocalFolders = (signal?: AbortSignal) =>
  api.get<FolderList>('/api/folders', { remote: false }, signal);

/** 读取订阅列表，供片库按来源筛选。 */
export const listLocalSubscriptions = (signal?: AbortSignal) =>
  api.get<SubscriptionList>('/api/subscriptions', {}, signal);

/** 提交下载请求；响应为入队回执，不代表媒体已下载。 */
export const downloadVideo = (bvid: string) => api.post<JobAck>(`${videoPath(bvid)}/download`);

/** 提交抢救请求；created 区分新任务和已存在的队列任务。 */
export const rescueVideo = (bvid: string) => api.post<JobAck>(`${videoPath(bvid)}/rescue`);

/** 提交历史弹幕回填任务，抓取结果需在任务完成后重新读取。 */
export const backfillHistory = (bvid: string) => api.post<JobAck>(`${videoPath(bvid)}/danmaku/history`);

/** 提交全量评论任务；入队成功不保证最终抓取覆盖全部评论。 */
export const fetchFullComments = (bvid: string) => api.post<JobAck>(`${videoPath(bvid)}/comments/full`);

/** 删除归档并加入不再同步列表；files 单独控制是否一并删除媒体文件。 */
export const deleteVideo = (bvid: string, files: boolean) =>
  request<DeleteResult>(videoPath(bvid), { method: 'DELETE', query: { files } });
