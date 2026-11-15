import { array, number, object, optionalObject, text, type JsonObject } from '../../shared/json.js';

export type TrackKind = 'video' | 'audio';
export interface RemoteFile {
  urls: string[];
  size: number | null;
  segment_base: [string | null, string | null] | null;
}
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
export interface DurlSegment {
  order: number;
  size: number;
  length_ms: number;
  urls: string[];
}
const URL_FIELDS = new Set(['baseUrl', 'base_url', 'backupUrl', 'backup_url', 'url']);
const peerHost = /(mcdn|pcdn|szbdyd\.com|^xy\d+x\d+x\d+x\d+xy|^\d+\.\d+\.\d+\.\d+$)/i;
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
export function deadline(urls: readonly string[]): number | null {
  const values = urls.flatMap((url) => {
    const value = new URL(url).searchParams.get('deadline');
    return value && /^\d+$/.test(value) ? [Number(value)] : [];
  });
  return values.length ? Math.min(...values) : null;
}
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
export const trackDescription = (track: DashTrack): JsonObject =>
  Object.fromEntries(Object.entries(track.raw).filter(([key]) => !URL_FIELDS.has(key)));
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
  summary(): JsonObject {
    return Object.fromEntries(
      ['quality', 'format', 'timelength', 'accept_quality', 'video_codecid']
        .filter((key) => this.raw[key] !== undefined)
        .map((key) => [key, this.raw[key]!]),
    );
  }
}
