import { api, buildUrl } from './client';
import type { CommentPage, CommentSort, DanmakuWindow, Subtitle } from './types';

const pagePath = (cid: string): string => `/api/pages/${encodeURIComponent(cid)}`;

export const manifestUrl = (cid: string): string => `${pagePath(cid)}/manifest.mpd`;

export const exportUrl = (cid: string, qn?: number): string =>
  buildUrl(`/media/export/${encodeURIComponent(cid)}.mp4`, { qn });

export const getDanmaku = (cid: string, from: number, to: number, signal?: AbortSignal) =>
  api.get<DanmakuWindow>(`${pagePath(cid)}/danmaku`, { from, to }, signal);

export const listSubtitles = (cid: string, signal?: AbortSignal) =>
  api.get<Subtitle[]>(`${pagePath(cid)}/subtitles`, {}, signal);

export const listComments = (bvid: string, sort: CommentSort, cursor: string | null, signal?: AbortSignal) =>
  api.get<CommentPage>(`/api/videos/${encodeURIComponent(bvid)}/comments`, { sort, cursor }, signal);
