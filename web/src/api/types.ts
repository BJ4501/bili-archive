// 接口中的字符串 ID 保持原样，避免转成 number 后丢失大整数精度。

/** B 站侧的可访问状态，不代表本地归档是否完整。 */
export type RemoteStatus =
  'normal' | 'reviewing' | 'invisible' | 'deleted' | 'region_locked' | 'charge_only' | 'paid' | 'converted_pgc';

/** 本地归档进度，与远端状态分别展示。 */
export type ArchiveStatus = 'pending' | 'partial' | 'complete' | 'unsalvageable';

export interface Owner {
  mid: number | null;
  name: string | null;
}

/** 视频库列表摘要；元数据可缺失，展示层需保留占位状态。 */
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

/** 已归档的媒体轨；id 对应 DASH representation，qn 和 codecid 沿用 B 站编号。 */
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

/** 按 cid 标识的分 P 版本；removed_at 非空时仍可保留本地轨道供回放。 */
export interface PageInfo {
  cid: string;
  page_no: number;
  part_title: string;
  duration: number | null;
  first_seen_at: string | null;
  removed_at: string | null;
  media_tracks: MediaTrack[];
}

/** 同一采样时刻的统计指标；null 表示未知，不能按零计入曲线。 */
export interface StatSnapshot {
  view: number | null;
  like: number | null;
  coin: number | null;
  fav: number | null;
  danmaku: number | null;
  reply: number | null;
  captured_at: string;
}

export type VideoTag = string | { tag_name: string };

export interface StatSeries {
  aid: string;
  bvid: string;
  items: StatSnapshot[];
}

/** 视频元数据的历史快照，与按 cid 区分的媒体版本独立。 */
export interface Revision {
  id: number;
  title: string | null;
  desc: string | null;
  tags: VideoTag[] | null;
  source: string | null;
  captured_at: string;
}

export interface VideoFolder {
  media_id: number;
  title: string | null;
  fav_time: string | null;
  unfavorited_at: string | null;
}

export type SubscriptionKind = 'uploader' | 'season' | 'series';

/** 发现该视频的订阅来源。 */
export interface VideoSubscription {
  id: number;
  kind: SubscriptionKind;
  title: string;
}

/** 片库筛选所需的订阅摘要。 */
export interface SubscriptionList {
  subscriptions: VideoSubscription[];
}

/** 本地归档详情，包含元数据快照、收藏关系及当前和历史分 P。 */
export interface VideoDetail {
  aid: string;
  bvid: string;
  title: string | null;
  desc: string | null;
  tags: VideoTag[] | null;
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
  /** 仅订阅发现的视频返回该字段。 */
  subscriptions?: VideoSubscription[];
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

/** 入队回执，不代表任务已完成；created 为 false 时复用已有任务。 */
export interface JobAck {
  id: number;
  status: string;
  created: boolean;
  aid: string;
}

/** 删除归档后的结果；files_deleted 单独表明是否删除了本地文件。 */
export interface DeleteResult {
  bvid: string;
  cancelled_jobs: number;
  files_deleted: boolean;
}

/** 原始弹幕展示数据；progress_ms 为视频内毫秒偏移，ctime 为 Unix 秒时间戳。 */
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

/** 单个播放时间窗口的弹幕响应，客户端按窗口缓存并排序。 */
export interface DanmakuWindow {
  cid: string;
  count: number;
  items: DanmakuItem[];
}

/** ASS 导出参数；比例均为小数，分辨率为视频像素，blocked 为原始屏蔽规则。 */
export interface AssExportRequest {
  width: number;
  height: number;
  opacity: number;
  area: 0.25 | 0.5 | 1;
  font_scale: number;
  density: number;
  scroll: boolean;
  top: boolean;
  bottom: boolean;
  blocked: string[];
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

/** 归档主楼评论；表情和图片元数据不作为 HTML 直接插入页面。 */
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

/** 评论游标分页及抓取覆盖信息；抓取不完整与达到全量页数上限分别记录。 */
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
  /** 原样传回接口；null 表示没有下一页，不按页码推算。 */
  next_cursor: string | null;
}

export type SearchType = 'danmaku' | 'comment';

/** Unicode 码点索引的左闭右开区间，不是 JavaScript UTF-16 下标。 */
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
  /** 命中上限时 total 仅为下界，界面需显示加号。 */
  total_capped: boolean;
  items: I[];
}

/** 以 type 区分命中结构，避免混用弹幕跳转时间和评论锚点。 */
export type SearchResult = SearchPage<'danmaku', DanmakuHit> | SearchPage<'comment', CommentHit>;
