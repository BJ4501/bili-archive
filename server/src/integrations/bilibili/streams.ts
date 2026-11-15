import { array, number, object, optionalObject, text, type JsonObject } from '../../shared/json.js';

export type TrackKind = 'video' | 'audio';

/** 续传定位结果，大小或索引范围未知时保留 null，不能用零伪装已知信息。 */
export interface RemoteFile {
  urls: string[];
  size: number | null;
  segment_base: [string | null, string | null] | null;
}

/** 规范化的 DASH 轨道，raw 含临时 URL，持久化必须经过 trackDescription。 */
export interface DashTrack {
  kind: TrackKind;
  id: number;
  codecid: number;
  codecs: string;
  bandwidth: number;
  width: number | null;
  height: number | null;
  frame_rate: string | null;
  init_range: string | null;
  index_range: string | null;
  urls: string[];
  raw: JsonObject;
  role: string;
}

/** 传统分段源按 order 拼接，length_ms 为毫秒，不带 DASH 索引范围。 */
export interface DurlSegment {
  order: number;
  size: number;
  length_ms: number;
  urls: string[];
}

const URL_FIELDS = new Set(['baseUrl', 'base_url', 'backupUrl', 'backup_url', 'url']);
const peerHost = /(mcdn|pcdn|szbdyd\.com|^xy\d+x\d+x\d+x\d+xy|^\d+\.\d+\.\d+\.\d+$)/i;

/** 主机特征只用于选源排序，不是安全域名白名单。 */
export function hostRank(url: string): number {
  const host = new URL(url).hostname;
  return peerHost.test(host) ? 2 : host.startsWith('upos-') ? 0 : 1;
}

/** 有普通 CDN 时排除 P2P 地址，全部为 P2P 时才保留，沿用旧下载源策略。 */
export function rankUrls(urls: string[]): string[] {
  const ranked = [...new Set(urls.filter(Boolean))].sort((a, b) => hostRank(a) - hostRank(b));
  const preferred = ranked.filter((url) => hostRank(url) < 2);
  return preferred.length ? preferred : ranked;
}

/** 取 URL 中最早的 deadline 秒数，没有可用字段时返回 null，由调用方处理过期。 */
export function deadline(urls: readonly string[]): number | null {
  const values = urls.flatMap((url) => {
    const value = new URL(url).searchParams.get('deadline');
    return value && /^\d+$/.test(value) ? [Number(value)] : [];
  });
  return values.length ? Math.min(...values) : null;
}

/** 刷新临时地址仍按种类、画质和编码定位同一轨道，不能只按画质匹配。 */
export const trackKey = (track: DashTrack): string => `${track.kind}:${track.id}:${track.codecid}`;

export const remoteTrack = (track: DashTrack): RemoteFile => ({
  urls: track.urls,
  size: null,
  segment_base: [track.init_range, track.index_range],
});
export const remoteSegment = (segment: DurlSegment): RemoteFile => ({
  urls: segment.urls,
  size: segment.size || null,
  segment_base: null,
});

/** 剔除已知临时 URL 字段后再落盘，不能直接把包含签名地址的 raw 写入归档。 */
export const trackDescription = (track: DashTrack): JsonObject =>
  Object.fromEntries(Object.entries(track.raw).filter(([key]) => !URL_FIELDS.has(key)));

/** 兼容两套字段命名并排序候选地址，索引区间保留原始字符串供 MPD 与校验使用。 */
export function parseTrack(kind: TrackKind, value: unknown, role = 'main'): DashTrack {
  const raw = object(value),
    base = optionalObject(raw.segment_base),
    legacy = optionalObject(raw.SegmentBase);
  return {
    kind,
    id: number(raw.id),
    codecid: number(raw.codecid),
    codecs: text(raw.codecs),
    bandwidth: number(raw.bandwidth),
    width: raw.width ? number(raw.width) : null,
    height: raw.height ? number(raw.height) : null,
    frame_rate: text(raw.frameRate || raw.frame_rate) || null,
    init_range: text(base.initialization || legacy.Initialization) || null,
    index_range: text(base.index_range || legacy.indexRange) || null,
    urls: rankUrls([
      text(raw.baseUrl || raw.base_url),
      ...array(raw.backupUrl || raw.backup_url).map((value) => text(value)),
    ]),
    raw,
    role,
  };
}

/** 保留原始描述供 tracks.json 使用，但持久化描述必须剔除带账号签名的临时 URL。 */
export class Playurl {
  readonly quality: number;
  readonly accept_quality: number[];
  readonly video: DashTrack[];
  readonly audio: DashTrack[];
  readonly extra_audio: DashTrack[];
  readonly durl: DurlSegment[];

  constructor(readonly raw: JsonObject) {
    const dash = optionalObject(raw.dash),
      dolby = optionalObject(dash.dolby),
      flac = optionalObject(dash.flac);
    this.quality = number(raw.quality);
    this.accept_quality = array(raw.accept_quality).map((value) => number(value));
    this.video = array(dash.video).map((value) => parseTrack('video', value));
    this.audio = array(dash.audio).map((value) => parseTrack('audio', value));
    this.extra_audio = [
      ...array(dolby.audio).map((value) => parseTrack('audio', value, 'dolby')),
      ...(flac.audio ? [parseTrack('audio', flac.audio, 'flac')] : []),
    ];

    this.durl = array(raw.durl)
      .map((value, index) => {
        const item = object(value);
        return {
          order: number(item.order) || index + 1,
          size: number(item.size),
          length_ms: number(item.length),
          urls: rankUrls([text(item.url), ...array(item.backup_url).map((value) => text(value))]),
        };
      })
      .sort((a, b) => a.order - b.order);
  }

  get is_dash(): boolean {
    return this.video.length > 0;
  }

  get deadline(): number | null {
    const values = [...this.video, ...this.audio, ...this.extra_audio, ...this.durl].flatMap((file) => {
      const at = deadline(file.urls);
      return at === null ? [] : [at];
    });
    return values.length ? Math.min(...values) : null;
  }

  find(key: string): DashTrack | undefined {
    return [...this.video, ...this.audio, ...this.extra_audio].find((track) => trackKey(track) === key);
  }

  /** 只挑允许落盘的播放能力字段，不输出整份含临时地址的 playurl 响应。 */
  summary(): JsonObject {
    return Object.fromEntries(
      ['quality', 'format', 'timelength', 'accept_quality', 'video_codecid']
        .filter((key) => this.raw[key] !== undefined)
        .map((key) => [key, this.raw[key]!]),
    );
  }
}
