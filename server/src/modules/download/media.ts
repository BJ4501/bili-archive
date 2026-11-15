import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { SqlRow } from '../../infrastructure/database/database.js';
import { exists, type Storage } from '../../infrastructure/storage/storage.js';
import type { MediaTools } from '../../integrations/ffmpeg/tools.js';
import { DomainError } from '../../shared/errors.js';
import { integer, number, text, type JsonObject } from '../../shared/json.js';
import type { SettingsService } from '../settings/service.js';
import type { DownloadRepository } from './repository.js';
import { CODEC_IDS } from './selection.js';
import { safeLanguage } from './subtitles.js';

/** 供 HTTP 层发送的已校验文件，相对路径始终以归档根目录解析。 */
export interface MediaFile {
  path: string;
  type: string;
  filename?: string;
  cacheControl?: string;
}

const escape = (value: unknown): string =>
  String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const attrs = (values: Record<string, unknown>) =>
  Object.entries(values)
    .map(([key, value]) => `${key}="${escape(value)}"`)
    .join(' ');

/** 每种视频 codec 独立 AdaptationSet，避免 dash.js 跨编码无缝切换失败。 */
export function buildMpd(tracks: SqlRow[], duration: number, url: (track: SqlRow) => string): string {
  const groups = new Map<string, SqlRow[]>(),
    adaptations: string[] = [];
  const videos = tracks.filter((track) => track.kind === 'video');
  const family = (track: SqlRow) => text(track.codecs).split('.')[0]!;
  for (const track of videos.sort((a, b) => (family(a) < family(b) ? -1 : family(a) > family(b) ? 1 : 0))) {
    const key = family(track),
      group = groups.get(key) ?? [];
    group.push(track);
    groups.set(key, group);
  }

  const audio = tracks.filter((track) => track.kind === 'audio');
  const sets: ['video' | 'audio', SqlRow[]][] = [...groups.values()].map((group) => ['video', group]);
  if (audio.length) sets.push(['audio', audio]);

  for (const [index, [kind, group]] of sets.entries()) {
    const representations = group
      .sort(
        (a, b) =>
          number(a.bandwidth) - number(b.bandwidth) ||
          (integer(a.id) < integer(b.id) ? -1 : integer(a.id) > integer(b.id) ? 1 : 0),
      )
      .map((track) => {
        const attributes: Record<string, unknown> = { id: track.id, bandwidth: track.bandwidth || 0 };
        if (track.codecs) attributes.codecs = track.codecs;
        if (kind === 'video')
          for (const [key, value] of [
            ['width', track.width],
            ['height', track.height],
            ['frameRate', track.frame_rate],
          ] as const)
            if (value) attributes[key] = value;
        const segment = track.index_range
          ? `<SegmentBase indexRange="${escape(track.index_range)}">${track.init_range ? `<Initialization range="${escape(track.init_range)}" />` : ''}</SegmentBase>`
          : '';
        return `<Representation ${attrs(attributes)}><BaseURL>${escape(url(track))}</BaseURL>${segment}</Representation>`;
      })
      .join('');
    adaptations.push(
      `<AdaptationSet ${attrs({ id: index, contentType: kind, mimeType: `${kind}/mp4`, segmentAlignment: 'true', startWithSAP: '1' })}>${representations}</AdaptationSet>`,
    );
  }

  return `<?xml version="1.0" encoding="UTF-8"?>\n<MPD ${attrs({
    xmlns: 'urn:mpeg:dash:schema:mpd:2011',
    profiles: 'urn:mpeg:dash:profile:isoff-on-demand:2011',
    type: 'static',
    mediaPresentationDuration: `PT${duration.toFixed(3)}S`,
    minBufferTime: 'PT1.5S',
  })}><Period id="0" start="PT0S">${adaptations.join('')}</Period></MPD>`;
}

async function fileStat(path: string) {
  try {
    const result = await stat(path);
    return result.isFile() ? result : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** 本地播放、字幕、封面缓存和 MP4 导出；所有文件路径必须位于归档根目录。 */
export class MediaService {
  constructor(
    private readonly repository: DownloadRepository,
    private readonly storage: Storage,
    private readonly tools: MediaTools,
    private readonly settings: SettingsService,
  ) {}

  private page(cid: bigint) {
    const result = this.repository.page(cid);
    if (!result?.video) throw new DomainError('not_found', 'unknown page');
    return { page: result.page, video: result.video };
  }

  /** 数据库路径也须校验根目录边界，文件已丢失时按 404 处理，不直接信任索引。 */
  async track(id: bigint): Promise<MediaFile> {
    const track = this.repository.track(id);
    if (!track) throw new DomainError('not_found', 'unknown track');

    const path = this.storage.resolve(text(track.path));
    if (!(await fileStat(path))) throw new DomainError('not_found', 'track file missing');
    return { path: this.storage.relative(path), type: track.kind === 'video' ? 'video/mp4' : 'audio/mp4' };
  }

  /** qn 只筛选视频轨，音频仍完整保留；没有视频轨时拒绝生成空播放清单。 */
  manifest(cid: bigint, quality?: number): string {
    const { page, video } = this.page(cid);
    const tracks = this.repository
      .tracks(cid)
      .filter((track) => quality === undefined || track.kind === 'audio' || number(track.bili_id) === quality);
    if (!tracks.some((track) => track.kind === 'video')) throw new DomainError('not_found', 'no video track');
    return buildMpd(tracks, number(page.duration || video.duration), (track) => `/media/track/${track.id}`);
  }

  async subtitles(cid: bigint): Promise<JsonObject[]> {
    const { video } = this.page(cid),
      prefix = `${cid}.`,
      directory = this.storage.subtitleDir(text(video.bvid));
    let names: string[];
    try {
      names = await readdir(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      names = [];
    }

    return names
      .filter((name) => name.startsWith(prefix) && name.endsWith('.vtt'))
      .map((name) => name.slice(prefix.length, -4))
      .filter((language) => language === safeLanguage(language))
      .sort()
      .map((language) => ({ lang: language, url: `/api/pages/${cid}/subtitles/${language}.vtt` }));
  }

  async subtitle(cid: bigint, language: string): Promise<MediaFile> {
    if (language !== safeLanguage(language)) throw new DomainError('invalid', 'bad subtitle language');

    const { video } = this.page(cid),
      path = this.storage.subtitlePath(text(video.bvid), cid, language, 'vtt');
    if (!(await fileStat(path))) throw new DomainError('not_found', 'subtitle not found');
    return { path: this.storage.relative(path), type: 'text/vtt; charset=utf-8' };
  }

  /** 固定尺寸白名单限制缓存规模，源图修改后按 mtime 重建缩略图。 */
  async cover(bvid: string, width?: number): Promise<MediaFile> {
    if (width !== undefined && ![160, 320, 640].includes(width))
      throw new DomainError('invalid', 'w must be one of (160, 320, 640)');

    const relative = this.repository.latestCover(bvid),
      source = relative ? this.storage.resolve(relative) : null;
    const sourceStat = source ? await fileStat(source) : null;
    if (!source || !sourceStat) throw new DomainError('not_found', 'cover not found');

    let path = source;
    if (width !== undefined) {
      path = this.storage.coverCachePath(bvid, width);
      const cached = await fileStat(path);
      if (!cached || cached.mtimeMs < sourceStat.mtimeMs) {
        await mkdir(dirname(path), { recursive: true });
        const temporary = join(dirname(path), `.${randomUUID().replaceAll('-', '')}.jpg`);
        try {
          await this.tools.scaleJpeg(source, width, temporary);
          await rename(temporary, path);
        } finally {
          await rm(temporary, { force: true });
        }
      }
    }
    return { path: this.storage.relative(path), type: 'image/jpeg', cacheControl: 'private, max-age=86400' };
  }

  /** 未指定 qn 时优先主轨道；只混入 AAC 音频，缓存按实际音视频轨道 ID 区分。 */
  async export(cid: bigint, quality?: number): Promise<MediaFile> {
    const { page, video } = this.page(cid),
      tracks = this.repository.tracks(cid);
    const order = this.settings
      .runtime()
      .codec_preference.flatMap((name) => (CODEC_IDS[name] === undefined ? [] : [CODEC_IDS[name]!]));
    const codecRank = (track: SqlRow) => {
      const index = order.indexOf(number(track.codecid));
      return index < 0 ? order.length : index;
    };

    const chosen = tracks
      .filter((track) => track.kind === 'video' && (quality === undefined || number(track.bili_id) === quality))
      .sort(
        (a, b) =>
          (quality === undefined ? Number(Boolean(b.is_primary)) - Number(Boolean(a.is_primary)) : 0) ||
          number(b.bili_id) - number(a.bili_id) ||
          codecRank(a) - codecRank(b),
      )[0];
    if (!chosen) throw new DomainError('not_found', 'no video track');

    const audio = tracks
      .filter((track) => track.kind === 'audio' && text(track.codecs, 'mp4a').startsWith('mp4a'))
      .sort(
        (a, b) =>
          Number(Boolean(b.is_primary)) - Number(Boolean(a.is_primary)) || number(b.bandwidth) - number(a.bandwidth),
      )[0];

    const path = join(this.storage.exportDir, `${cid}_${chosen.id}_${audio?.id ?? 0}.mp4`);
    if (!(await exists(path))) {
      await mkdir(dirname(path), { recursive: true });
      const temporary = join(dirname(path), `.${randomUUID().replaceAll('-', '')}.mp4`);
      try {
        await this.tools.mux(
          this.storage.resolve(text(chosen.path)),
          audio ? this.storage.resolve(text(audio.path)) : null,
          temporary,
        );
        await rename(temporary, path);
      } finally {
        await rm(temporary, { force: true });
      }
    }

    return {
      path: this.storage.relative(path),
      type: 'video/mp4',
      filename: `${video.bvid}_p${page.page_no}_${chosen.bili_id}.mp4`,
    };
  }

  /** 按文件修改时间淘汰超过一天的导出缓存，不以最近读取时间续期。 */
  async cleanupExports(now: number): Promise<number> {
    let names: string[];
    try {
      names = await readdir(this.storage.exportDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return 0;
    }

    let removed = 0;
    for (const name of names) {
      const path = join(this.storage.exportDir, name),
        info = await fileStat(path);
      if (info && now - info.mtimeMs / 1000 > 86400) {
        await rm(path, { force: true });
        removed++;
      }
    }

    return removed;
  }
}
