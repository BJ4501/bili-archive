import { api, buildUrl, requestBlob } from './client';
import type { AssExportRequest, CommentPage, CommentSort, DanmakuWindow, Subtitle } from './types';

const pagePath = (cid: string): string => `/api/pages/${encodeURIComponent(cid)}`;

/** 按分 P 版本读取本地 DASH 清单，供 dash.js 自行加载媒体轨。 */
export const manifestUrl = (cid: string): string => `${pagePath(cid)}/manifest.mpd`;

/** MP4 导出地址；qn 可指定清晰度，交由浏览器下载而非按 JSON 解析。 */
export const exportUrl = (cid: string, qn?: number): string =>
  buildUrl(`/media/export/${encodeURIComponent(cid)}.mp4`, { qn });

/** 查询以秒为单位的播放时间窗口；返回项的 progress_ms 仍以毫秒计。 */
export const getDanmaku = (cid: string, from: number, to: number, signal?: AbortSignal) =>
  api.get<DanmakuWindow>(`${pagePath(cid)}/danmaku`, { from, to }, signal);

/** 按播放器偏好生成整个分 P 的 ASS 弹幕，返回文件内容供浏览器保存。 */
export const exportAss = (cid: string, body: AssExportRequest) =>
  requestBlob(`${pagePath(cid)}/danmaku/ass`, { method: 'POST', body });

/** 列出归档字幕及其地址；没有字幕时返回空列表。 */
export const listSubtitles = (cid: string, signal?: AbortSignal) =>
  api.get<Subtitle[]>(`${pagePath(cid)}/subtitles`, {}, signal);

/** 读取归档评论的一页；排序切换后须丢弃旧游标，从 null 开始。 */
export const listComments = (bvid: string, sort: CommentSort, cursor: string | null, signal?: AbortSignal) =>
  api.get<CommentPage>(`/api/videos/${encodeURIComponent(bvid)}/comments`, { sort, cursor }, signal);
