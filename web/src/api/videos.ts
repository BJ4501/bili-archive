import { api, request } from './client';
import type { DeleteResult, FolderList, JobAck, StatSeries, VideoDetail, VideoList } from './types';

type Query = Record<string, string | number | null | undefined>;

const videoPath = (bvid: string): string => `/api/videos/${encodeURIComponent(bvid)}`;

export const listVideos = (query: Query, signal?: AbortSignal) => api.get<VideoList>('/api/videos', query, signal);

export const getVideo = (bvid: string, signal?: AbortSignal) => api.get<VideoDetail>(videoPath(bvid), {}, signal);

export const getStatSeries = (bvid: string, range: { from?: string; to?: string } = {}, signal?: AbortSignal) =>
  api.get<StatSeries>(`${videoPath(bvid)}/stats/series`, range, signal);

export const listLocalFolders = (signal?: AbortSignal) =>
  api.get<FolderList>('/api/folders', { remote: false }, signal);

export const downloadVideo = (bvid: string) => api.post<JobAck>(`${videoPath(bvid)}/download`);

export const rescueVideo = (bvid: string) => api.post<JobAck>(`${videoPath(bvid)}/rescue`);

export const backfillHistory = (bvid: string) => api.post<JobAck>(`${videoPath(bvid)}/danmaku/history`);

export const fetchFullComments = (bvid: string) => api.post<JobAck>(`${videoPath(bvid)}/comments/full`);

export const deleteVideo = (bvid: string, files: boolean) =>
  request<DeleteResult>(videoPath(bvid), { method: 'DELETE', query: { files } });
