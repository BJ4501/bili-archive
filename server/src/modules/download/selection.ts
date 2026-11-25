import type { RuntimeSettings } from '../../config/settings.js';
import type { DashTrack, Playurl } from '../../integrations/bilibili/streams.js';

export const LABELS: Record<string, number> = {
  '240p': 6,
  '360p': 16,
  '480p': 32,
  '720p': 64,
  '720p60': 74,
  '1080p': 80,
  '1080p+': 112,
  '1080p60': 116,
  '4k': 120,
  hdr: 125,
  dolby: 126,
  '8k': 127,
};
export const CODEC_IDS: Record<string, number> = { avc: 7, hevc: 12, av1: 13 };

/** best 表示无上限，数字 qn 原样使用；未知清晰度名称拒绝解析。 */
export function policyCap(policy: string): number | null {
  const clean = policy.trim().toLowerCase();
  if (clean === 'best') return null;
  const label = clean.slice(clean.indexOf(':') + 1);
  if (/^\d+$/.test(label)) return Number(label);
  if (LABELS[label] === undefined) throw new RangeError(`unknown quality '${label}'`);
  return LABELS[label];
}

/** 只在非空的收藏夹或订阅覆盖中取最高要求，均未指定时才采用全局策略。 */
export function strongestPolicy(base: string, overrides: (string | null)[]): string {
  return (
    overrides
      .filter((value): value is string => Boolean(value))
      .sort((a, b) => (policyCap(b) || 128) - (policyCap(a) || 128))[0] ?? base
  );
}

/** 解读画质上限、编码顺序和附加轨道偏好，供请求参数与本地选轨共用。 */
export class Preferences {
  readonly cap: number | null;
  readonly codecs: string[];
  readonly hdr: boolean;
  readonly extra_audio: boolean;

  constructor(
    runtime: Pick<RuntimeSettings, 'quality_policy' | 'codec_preference' | 'hdr' | 'extra_audio'>,
    policy = runtime.quality_policy,
  ) {
    this.cap = policyCap(policy);
    this.codecs = runtime.codec_preference;
    this.hdr = runtime.hdr;
    this.extra_audio = runtime.extra_audio;
  }

  get request_qn(): number {
    return this.cap ?? 127;
  }

  allows(qn: number): boolean {
    return (this.hdr || ![125, 126].includes(qn)) && (this.cap === null || qn <= this.cap);
  }
}

/** 优先最高允许画质，再按编码偏好排序；没有轨道时返回 null。 */
export function selectVideo(tracks: DashTrack[], preferences: Preferences): DashTrack | null {
  let allowed = tracks.filter((track) => preferences.allows(track.id));
  if (!allowed.length) {
    // 无符合配置的源时仍保全最低可用档，优先 SDR；保底结果可能突破上限或 HDR 开关。
    const sdr = tracks.filter((track) => ![125, 126].includes(track.id)),
      pool = sdr.length ? sdr : tracks;
    const lowest = Math.min(...pool.map((track) => track.id));
    allowed = pool.filter((track) => track.id === lowest);
  }

  const highest = Math.max(...allowed.map((track) => track.id)),
    order = preferences.codecs.flatMap((codec) => (CODEC_IDS[codec] === undefined ? [] : [CODEC_IDS[codec]!]));
  const rank = (track: DashTrack) => {
    const index = order.indexOf(track.codecid);
    return index < 0 ? order.length : index;
  };

  return allowed.filter((track) => track.id === highest).sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

/** 优先兼容性更好的 AAC，同类中取最高带宽；无 AAC 才从其余音频中选择。 */
export function selectAudio(tracks: DashTrack[]): DashTrack | null {
  const aac = tracks.filter((track) => track.codecs.startsWith('mp4a'));
  return [...(aac.length ? aac : tracks)].sort((a, b) => b.bandwidth - a.bandwidth || b.id - a.id)[0] ?? null;
}

/** 主音视频轨之外只按开关追加特殊音频；无视频时不返回纯音频下载方案。 */
export function selectTracks(playurl: Playurl, preferences: Preferences) {
  const video = selectVideo(playurl.video, preferences);
  if (!video) return null;

  const audio = selectAudio(playurl.audio);
  return {
    video,
    audio,
    tracks: [video, ...(audio ? [audio] : []), ...(preferences.extra_audio ? playurl.extra_audio : [])],
  };
}

export const availableQuality = (playurl: Playurl, preferences: Preferences): number =>
  playurl.is_dash ? (selectVideo(playurl.video, preferences)?.id ?? 0) : playurl.quality;
export const higherQuality = (offered: number[], current: number, preferences: Preferences): boolean =>
  offered.some((qn) => qn > current && preferences.allows(qn));

/** 宣称支持高档位却只返回 480p 及以下时提示复查登录，不直接证明凭证已失效。 */
export function looksLoggedOut(playurl: Playurl, preferences: Preferences): boolean {
  const offered = playurl.video.length ? Math.max(...playurl.video.map((track) => track.id)) : playurl.quality;
  return offered <= 32 && playurl.accept_quality.some((qn) => qn > 32 && preferences.allows(qn));
}
