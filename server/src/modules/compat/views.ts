import type { SqlRow } from '../../infrastructure/database/database.js';
import { scalar } from '../../infrastructure/database/codec.js';
import {
  array,
  integer,
  number,
  object,
  optionalObject,
  parseJson,
  text,
  type JsonObject,
  type JsonValue,
} from '../../shared/json.js';
import { epoch, optionalTime } from '../../shared/time.js';
import { CODEC_IDS, LABELS } from '../download/selection.js';
import type { Archived, CompatRepository } from './repository.js';

/** 代理模式使用供用户脚本拦截的占位地址，不向页面暴露真实媒体地址或凭证。 */
export const proxyUrl = (track: SqlRow): string => `https://bili-archive.invalid/track/${track.id}`;

const QN_FORMATS: Record<number, string> = {
  127: 'hdflv2',
  126: 'hdflv2',
  125: 'hdflv2',
  120: 'hdflv2',
  116: 'flv_p60',
  112: 'hdflv2',
  80: 'flv',
  74: 'flv720_p60',
  64: 'flv720',
  32: 'flv480',
  16: 'mp4',
  6: 'mp4',
};
const QN_NAMES = Object.fromEntries(Object.entries(LABELS).map(([label, qn]) => [qn, label.toUpperCase()]));
const qnFormat = (qn: number) => QN_FORMATS[qn] ?? 'flv';
const qnName = (qn: number) => QN_NAMES[qn] ?? String(qn);
export const qualities = (tracks: SqlRow[]): number[] =>
  [...new Set(tracks.map((track) => number(track.bili_id)))].sort((a, b) => b - a);

/** 不同播放器读取不同字段风格，camelCase 与 snake_case 别名必须同时保留。 */
function dashTrack(track: SqlRow, url: string): JsonObject {
  const video = track.kind === 'video',
    frame = video ? text(track.frame_rate) : '',
    init = text(track.init_range),
    index = text(track.index_range);
  const mime = video ? 'video/mp4' : 'audio/mp4',
    sap = video ? 1 : 0;
  return {
    id: scalar(track.bili_id),
    baseUrl: url,
    base_url: url,
    backupUrl: [url],
    backup_url: [url],
    bandwidth: scalar(track.bandwidth) || 0,
    mimeType: mime,
    mime_type: mime,
    codecs: text(track.codecs),
    width: video ? scalar(track.width) || 0 : 0,
    height: video ? scalar(track.height) || 0 : 0,
    frameRate: frame,
    frame_rate: frame,
    sar: video ? '1:1' : '',
    startWithSap: sap,
    start_with_sap: sap,
    SegmentBase: { Initialization: init, indexRange: index },
    segment_base: { initialization: init, index_range: index },
    codecid: video ? scalar(track.codecid) || 0 : 0,
  };
}

/** 兼容端只声明本地存在的 DASH 轨道，保留 B 站字段别名与空值语义。 */
export function playurlData(
  archived: Archived,
  page: SqlRow,
  requested: number | undefined,
  urlFor: (track: SqlRow) => string,
  codecs: readonly string[],
): JsonObject | null {
  const cid = integer(page.cid),
    videos = archived.videoTracks(cid);
  if (!videos.length) return null;

  // 取不高于请求的最高本地档位；所有本地档位都更高时保底使用最低档，避免空清单。
  const local = qualities(videos),
    quality = requested === undefined ? local[0]! : (local.find((qn) => qn <= requested) ?? local.at(-1)!);
  const order = codecs.flatMap((codec) => (CODEC_IDS[codec] === undefined ? [] : [CODEC_IDS[codec]!]));
  const rank = (track: SqlRow) => {
    const index = order.indexOf(number(track.codecid));
    return index < 0 ? order.length : index;
  };

  const chosen = videos
    .filter((track) => number(track.bili_id) <= quality)
    .sort((a, b) => number(b.bili_id) - number(a.bili_id) || rank(a) - rank(b));
  const seconds = number(page.duration || archived.video.duration || 0),
    audio = archived.audioTracks(cid);
  const regular = audio
    .filter((track) => ![30250, 30251].includes(number(track.bili_id)))
    .sort(
      (a, b) =>
        Number(b.is_primary) - Number(a.is_primary) ||
        (integer(a.bandwidth || 0) < integer(b.bandwidth || 0)
          ? 1
          : integer(a.bandwidth || 0) > integer(b.bandwidth || 0)
            ? -1
            : 0),
    );
  // Dolby 和 FLAC 按 B 站约定放入独立字段，不混入普通音频列表。
  const dolby = audio.filter((track) => track.bili_id === 30250n).map((track) => dashTrack(track, urlFor(track))),
    flac = audio.find((track) => track.bili_id === 30251n);

  return {
    from: 'local',
    result: 'suee',
    message: '',
    quality,
    format: qnFormat(quality),
    timelength: seconds * 1000,
    accept_format: local.map(qnFormat).join(','),
    accept_description: local.map(qnName),
    accept_quality: local,
    video_codecid: scalar(chosen[0]!.codecid) || 0,
    seek_param: 'start',
    seek_type: 'offset',
    dash: {
      duration: seconds,
      minBufferTime: 1.5,
      min_buffer_time: 1.5,
      video: chosen.map((track) => dashTrack(track, urlFor(track))),
      audio: regular.length ? regular.map((track) => dashTrack(track, urlFor(track))) : null,
      dolby: dolby.length ? { type: 1, audio: dolby } : null,
      flac: flac ? { display: true, audio: dashTrack(flac, urlFor(flac)) } : null,
    },
    support_formats: local.map((qn) => ({
      quality: qn,
      format: qnFormat(qn),
      new_description: qnName(qn),
      display_desc: qnName(qn),
      superscript: '',
      codecs: [
        ...new Set(videos.filter((track) => number(track.bili_id) === qn).map((track) => text(track.codecs))),
      ].sort(),
      can_watch_qn_reason: 0,
      limit_watch_reason: 0,
      report: {},
    })),
    high_format: null,
    last_play_time: 0,
    last_play_cid: 0,
    view_info: null,
    play_conf: { is_new_description: false },
    cur_language: '',
    cur_production_type: 0,
    auto_qn_resp: { dyeid: '', qn_feature: { quality_tag: '', tid_name: '', sub_tid_name: '' } },
  };
}

const RIGHTS = [
  'bp',
  'elec',
  'download',
  'movie',
  'pay',
  'hd5',
  'no_reprint',
  'autoplay',
  'ugc_pay',
  'is_cooperation',
  'ugc_pay_preview',
  'no_background',
  'clean_mode',
  'is_stein_gate',
  'is_360',
  'no_share',
  'arc_pay',
  'free_watch',
];
const STATS = [
  'aid',
  'view',
  'danmaku',
  'reply',
  'favorite',
  'coin',
  'share',
  'now_rank',
  'his_rank',
  'like',
  'dislike',
  'vt',
];
const VIEW: JsonObject = {
  bvid: '',
  aid: 0,
  videos: 0,
  tid: 0,
  tid_v2: 0,
  tname: '',
  tname_v2: '',
  copyright: 1,
  pic: '',
  title: '',
  pubdate: 0,
  ctime: 0,
  desc: '',
  desc_v2: null,
  state: 0,
  duration: 0,
  rights: Object.fromEntries(RIGHTS.map((key) => [key, 0])),
  owner: { mid: 0, name: '', face: '' },
  stat: { ...Object.fromEntries(STATS.map((key) => [key, 0])), evaluation: '' },
  argue_info: { argue_msg: '', argue_type: 0, argue_link: '' },
  dynamic: '',
  cid: 0,
  dimension: { width: 0, height: 0, rotate: 0 },
  premiere: null,
  teenage_mode: 0,
  is_chargeable_season: false,
  is_story: false,
  is_upower_exclusive: false,
  is_upower_play: false,
  is_upower_preview: false,
  enable_vt: 0,
  vt_display: '',
  is_upower_exclusive_with_qa: false,
  is_hua_sheng: false,
  no_cache: false,
  pages: [],
  subtitle: null,
  label: { type: 0 },
  is_season_display: false,
  user_garb: { url_image_ani_cut: '' },
  honor_reply: { honor: [] },
  like_icon: '',
  need_jump_bv: false,
  disable_show_up_info: false,
  is_story_play: 1,
  is_view_self: false,
};

function isObject(value: JsonValue | undefined): value is JsonObject {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/** 对象递归合并，数组及标量整体替换；深拷贝隔离模板，避免响应修改污染其他请求。 */
export function deepMerge(base: JsonObject, value: JsonObject): JsonObject {
  return Object.fromEntries(
    Object.entries({ ...base, ...value }).map(([key, item]) => [
      key,
      isObject(item) && isObject(base[key]) ? deepMerge(base[key], item) : structuredClone(item),
    ]),
  );
}

const https = (value: string) => (value.startsWith('//') ? `https:${value}` : value.replace(/^http:\/\//, 'https://'));
const ts = (value: unknown) => (value ? Math.trunc(epoch(optionalTime(value)!)) : 0);
const revisionJson = (row: SqlRow | null | undefined) => optionalObject(parseJson(text(row?.raw_json) || 'null'));

/** 以最近详情快照保留兼容字段，再用当前索引补齐标题、分 P、用户及统计信息。 */
export function viewData(archived: Archived, sources: ReturnType<CompatRepository['sources']>): JsonObject {
  const { video, latest } = archived,
    base = optionalObject(revisionJson(sources.base).data),
    data = deepMerge(VIEW, base);
  const recorded = new Map(
    array(data.pages)
      .map(object)
      .filter((page) => page.cid)
      .map((page) => [integer(page.cid), page]),
  );
  // 优先当前分 P；全部已移除时仍返回历史分 P，便于播放本地留存媒体。
  const live = archived.pages.filter((page) => page.removed_at === null);
  const pages = (live.length ? live : archived.pages).map((page) => {
    const old = recorded.get(integer(page.cid)) ?? {},
      track = archived.videoTracks(integer(page.cid))[0];
    return {
      ...old,
      cid: integer(page.cid),
      page: scalar(page.page_no),
      from: old.from || 'vupload',
      part: text(page.part_title),
      duration: scalar(page.duration) || 0,
      vid: old.vid || '',
      weblink: old.weblink || '',
      dimension: old.dimension || { width: scalar(track?.width) || 0, height: scalar(track?.height) || 0, rotate: 0 },
      first_frame: https(text(old.first_frame)),
      ctime: old.ctime || ts(page.first_seen_at),
    };
  });

  if (latest) {
    data.title = text(latest.title);
    data.desc = text(latest.desc);
    data.desc_v2 = latest.desc ? [{ raw_text: text(latest.desc), type: 1, biz_id: 0 }] : null;
  }

  const raw = revisionJson(latest),
    cover = optionalObject(raw.data)[raw.source === 'fav_list' ? 'cover' : 'pic'];
  const owner = { ...object(data.owner) };
  if (video.owner_mid) owner.mid = integer(video.owner_mid);
  if (sources.owner) {
    owner.name = text(sources.owner.uname) || owner.name!;
    owner.face = text(sources.owner.face_url) || owner.face!;
  }
  owner.face = https(text(owner.face));

  const stats: JsonObject = { ...object(data.stat), aid: integer(video.aid) };
  for (const [field, column] of Object.entries({
    view: 'view',
    danmaku: 'danmaku',
    reply: 'reply',
    favorite: 'fav',
    coin: 'coin',
    like: 'like',
  })) {
    const value = sources.stat?.[column];
    if (value !== null && value !== undefined) stats[field] = scalar(value);
  }

  Object.assign(data, {
    aid: integer(video.aid),
    bvid: text(video.bvid),
    pic: https(text(data.pic || cover)),
    duration: scalar(video.duration) || pages.reduce((sum, page) => sum + number(page.duration), 0),
    videos: pages.length,
    pages,
    owner,
    stat: stats,
  });

  if (video.pubdate) {
    data.pubdate = ts(video.pubdate);
    data.ctime ||= data.pubdate;
  }
  if (pages.length) {
    data.cid = pages[0]!.cid;
    data.dimension = pages[0]!.dimension;
  }

  return data;
}
