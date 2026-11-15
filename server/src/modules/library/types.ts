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
export interface VideoFilter {
  q?: string;
  folder?: bigint;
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
