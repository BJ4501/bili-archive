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
export function policyCap(policy: string): number | null {
  const clean = policy.trim().toLowerCase();
  if (clean === 'best') return null;
  const label = clean.slice(clean.indexOf(':') + 1);
  if (/^\d+$/.test(label)) return Number(label);
  if (LABELS[label] === undefined) throw new RangeError(`unknown quality '${label}'`);
  return LABELS[label];
}
export function strongestPolicy(base: string, overrides: (string | null)[]): string {
  return (
    overrides
      .filter((value): value is string => Boolean(value))
      .sort((a, b) => (policyCap(b) || 128) - (policyCap(a) || 128))[0] ?? base
  );
}
/** 优先取最高允许画质，再按 codec 排序；低于配置下限的实际源仍可作为保底。 */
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
export function selectVideo(tracks: DashTrack[], preferences: Preferences): DashTrack | null {
  let allowed = tracks.filter((track) => preferences.allows(track.id));
  if (!allowed.length) {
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
export function selectAudio(tracks: DashTrack[]): DashTrack | null {
  const aac = tracks.filter((track) => track.codecs.startsWith('mp4a'));
  return [...(aac.length ? aac : tracks)].sort((a, b) => b.bandwidth - a.bandwidth || b.id - a.id)[0] ?? null;
}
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
export function looksLoggedOut(playurl: Playurl, preferences: Preferences): boolean {
  const offered = playurl.video.length ? Math.max(...playurl.video.map((track) => track.id)) : playurl.quality;
  return offered <= 32 && playurl.accept_quality.some((qn) => qn > 32 && preferences.allows(qn));
}
