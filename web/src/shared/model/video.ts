import type { ArchiveStatus, RemoteStatus } from '@/api/types';

/** B 站可访问状态与本地归档状态独立，远端失效不代表本地不可播放。 */
export const REMOTE_STATUS_LABELS: Record<RemoteStatus, string> = {
  normal: '正常',
  reviewing: '审核中',
  invisible: '仅自己可见',
  deleted: '已删除',
  region_locked: '地区限制',
  charge_only: '充电专属',
  paid: '付费',
  converted_pgc: '已转番剧',
};

export const ARCHIVE_STATUS_LABELS: Record<ArchiveStatus, string> = {
  pending: '待下载',
  partial: '部分归档',
  complete: '已归档',
  unsalvageable: '无法抢救',
};

export const REMOTE_STATUSES = Object.keys(REMOTE_STATUS_LABELS) as RemoteStatus[];
export const ARCHIVE_STATUSES = Object.keys(ARCHIVE_STATUS_LABELS) as ArchiveStatus[];
export const INVALID_STATUSES = REMOTE_STATUSES.filter((s) => s !== 'normal');

/** 键名沿用 B 站 qn 编号，并非连续的分辨率数值。 */
export const QUALITY_LABELS: Record<number, string> = {
  6: '240P',
  16: '360P',
  32: '480P',
  64: '720P',
  74: '720P60',
  80: '1080P',
  112: '1080P+',
  116: '1080P60',
  120: '4K',
  125: 'HDR',
  126: '杜比视界',
  127: '8K',
};

export const CODEC_LABELS: Record<string, string> = { avc: 'AVC', hevc: 'HEVC', av1: 'AV1' };
const CODEC_BY_ID: Record<number, string> = { 7: 'AVC', 12: 'HEVC', 13: 'AV1' };

// 未识别的服务端枚举保留原值，避免新状态被误标成已知状态。
export const remoteLabel = (status: string): string => REMOTE_STATUS_LABELS[status as RemoteStatus] ?? status;

export const archiveLabel = (status: string): string => ARCHIVE_STATUS_LABELS[status as ArchiveStatus] ?? status;

export const qualityLabel = (qn: number): string => QUALITY_LABELS[qn] ?? `qn${qn}`;

export const codecLabel = (codecid: number, codecs: string | null): string =>
  CODEC_BY_ID[codecid] ?? codecs ?? String(codecid);
