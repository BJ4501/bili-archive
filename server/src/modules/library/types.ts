/** 远端可访问状态与本地归档完整度分开记录，远端失效不代表本地不可播放。 */
export const REMOTE_STATUSES = [
  'normal',
  'reviewing',
  'invisible',
  'deleted',
  'region_locked',
  'charge_only',
  'paid',
  'converted_pgc',
] as const;
export const ARCHIVE_STATUSES = ['pending', 'partial', 'complete', 'unsalvageable'] as const;
export type RemoteStatus = (typeof REMOTE_STATUSES)[number];
export type ArchiveStatus = (typeof ARCHIVE_STATUSES)[number];

/** 服务层规范化后的查询条件；ID 保留 bigint，日期边界使用带时区时间。 */
export interface VideoFilter {
  q?: string;
  folder?: bigint;
  subscription?: bigint;
  up?: bigint;
  remote_status?: readonly RemoteStatus[];
  archive_status?: readonly ArchiveStatus[];
  qn?: number;
  codec?: string;
  dur_min?: number;
  dur_max?: number;
  fav_from?: string;
  fav_to?: string;
  sort?: 'fav_time' | 'pubdate' | 'view' | 'duration';
  order?: 'asc' | 'desc';
  page?: number;
  page_size?: number;
}
