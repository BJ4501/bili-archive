export type RemoteStatus =
  'normal' | 'reviewing' | 'invisible' | 'deleted' | 'region_locked' | 'charge_only' | 'paid' | 'converted_pgc';

export type ArchiveStatus = 'pending' | 'partial' | 'complete' | 'unsalvageable';

export interface Owner {
  mid: number | null;
  name: string | null;
}

export interface VideoCard {
  aid: string;
  bvid: string;
  title: string | null;
  cover: string | null;
  owner: Owner;
  duration: number | null;
  pages: number;
  pubdate: string | null;
  fav_time: string | null;
  view: number | null;
  remote_status: RemoteStatus;
  archive_status: ArchiveStatus;
}

export interface VideoList {
  total: number;
  page: number;
  page_size: number;
  items: VideoCard[];
}

export interface MediaTrack {
  id: number;
  kind: 'video' | 'audio';
  qn: number;
  codecid: number;
  codecs: string | null;
  width: number | null;
  height: number | null;
  size: number | null;
  is_primary: boolean;
}

export interface PageInfo {
  cid: string;
  page_no: number;
  part_title: string;
  duration: number | null;
  first_seen_at: string | null;
  removed_at: string | null;
  media_tracks: MediaTrack[];
}

export interface StatSnapshot {
  view: number | null;
  like: number | null;
  coin: number | null;
  fav: number | null;
  danmaku: number | null;
  reply: number | null;
  captured_at: string;
}

export interface StatSeries {
  aid: string;
  bvid: string;
  items: StatSnapshot[];
}

export interface Revision {
  id: number;
  title: string | null;
  desc: string | null;
  tags: string[] | null;
  source: string | null;
  captured_at: string;
}

export interface VideoFolder {
  media_id: number;
  title: string | null;
  fav_time: string | null;
  unfavorited_at: string | null;
}

export interface VideoDetail {
  aid: string;
  bvid: string;
  title: string | null;
  desc: string | null;
  tags: string[] | null;
  cover: string | null;
  url: string;
  owner: Owner;
  pubdate: string | null;
  duration: number | null;
  remote_status: RemoteStatus;
  archive_status: ArchiveStatus;
  incomplete_reason: string | null;
  stat: StatSnapshot | null;
  folders: VideoFolder[];
  revisions: Revision[];
  pages: PageInfo[];
}

export interface Folder {
  media_id: number;
  title: string | null;
  monitored: boolean;
  items: number;
}

export interface FolderList {
  folders: Folder[];
}

export interface JobAck {
  id: number;
  status: string;
  created: boolean;
  aid: string;
}

export interface DeleteResult {
  bvid: string;
  cancelled_jobs: number;
  files_deleted: boolean;
}

export interface DanmakuItem {
  dmid: string;
  progress_ms: number;
  mode: number;
  fontsize: number;
  color: number;
  ctime: number | null;
  mid_hash: string | null;
  content: string;
  pool: number;
  weight: number;
  attr: number;
}

export interface DanmakuWindow {
  cid: string;
  count: number;
  items: DanmakuItem[];
}

export interface Subtitle {
  lang: string;
  url: string;
}

export type CommentSort = 'hot' | 'time';

export interface CommentPicture {
  src: string | null;
  width: number | null;
  height: number | null;
}

export interface CommentItem {
  rpid: string;
  mid: string | null;
  uname: string;
  face_url: string | null;
  content: string;
  emotes: Record<string, string>;
  pictures: CommentPicture[];
  like: number;
  ctime: number | null;
  reply_count: number;
  top: boolean;
  up_like: boolean;
  up_reply: boolean;
}

export interface CommentPage {
  aid: string;
  bvid: string;
  sort: CommentSort;
  total: number | null;
  stored: number;
  partial: boolean;
  fetched_at: string | null;
  full_fetched_at: string | null;
  full_capped: boolean;
  items: CommentItem[];
  next_cursor: string | null;
}

export type SearchType = 'danmaku' | 'comment';

export type Highlight = [number, number];

export interface DanmakuHit {
  dmid: string;
  cid: string;
  aid: string;
  bvid: string;
  page_no: number;
  progress_ms: number;
  content: string;
  highlights: Highlight[];
  ctime: number | null;
  title: string;
}

export interface CommentHit {
  rpid: string;
  aid: string;
  bvid: string;
  root: string;
  content: string;
  highlights: Highlight[];
  ctime: number | null;
  mid: string | null;
  uname: string;
  like: number;
  title: string;
}

interface SearchPage<T extends SearchType, I> {
  q: string;
  type: T;
  page: number;
  page_size: number;
  total: number;
  total_capped: boolean;
  items: I[];
}

export type SearchResult = SearchPage<'danmaku', DanmakuHit> | SearchPage<'comment', CommentHit>;
