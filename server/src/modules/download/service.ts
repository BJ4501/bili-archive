import { readFile, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { exists, type Storage } from '../../infrastructure/storage/storage.js';
import { API, type BiliClient } from '../../integrations/bilibili/client.js';
import { NotLoggedInError, TransportError } from '../../integrations/bilibili/errors.js';
import {
  Playurl,
  remoteSegment,
  remoteTrack,
  trackDescription,
  trackKey,
  type DashTrack,
  type RemoteFile,
  type TrackKind,
} from '../../integrations/bilibili/streams.js';
import { verifySegmentBase } from '../../integrations/ffmpeg/boxes.js';
import type { MediaTools, TrackInfo } from '../../integrations/ffmpeg/tools.js';
import { DomainError } from '../../shared/errors.js';
import { array, object, optionalObject, parseJson, text, type JsonObject } from '../../shared/json.js';
import { epoch, optionalTime, type Clock } from '../../shared/time.js';
import type { AccountsService } from '../accounts/service.js';
import type { SettingsService } from '../settings/service.js';
import { discard, RangeFetcher, StreamGoneError, type Locator } from './fetcher.js';
import type { DownloadRepository, NewTrack, PageRef } from './repository.js';
import {
  availableQuality,
  higherQuality,
  looksLoggedOut,
  Preferences,
  selectTracks,
  strongestPolicy,
} from './selection.js';
import { fetchSubtitles } from './subtitles.js';

export class NoStreamError extends TransportError {}
export class ValidationError extends TransportError {}

/** 容许至少两秒或总时长 1% 的封装误差；无期望时长时仍要求探测结果为正。 */
export const durationOkay = (actual: number, expected: number | null): boolean =>
  actual > 0 && (!expected || Math.abs(actual - expected) <= Math.max(2, expected * 0.01));

/** durl 拆出的音频没有 DASH 编号，按码率归入兼容音质档位。 */
export const durlAudioId = (bandwidth: number): number =>
  bandwidth <= 80000 ? 30216 : bandwidth <= 150000 ? 30232 : 30280;

/** 分 P 结果与新增轨道数；accept_quality 为上游宣称的档位，不保证已有可下载源。 */
export interface DownloadReport {
  pages: Record<string, number | null>;
  accept_quality: Record<string, number[]>;
  new_tracks: number;
  incomplete_reason: string | null;
  min_qn: number | null;
}

type Context = { priority: number; signal?: AbortSignal };

/** playurl 在到期前十分钟刷新，强制刷新仍按原轨道键定位，不能悄悄切换编码。 */
export class PlayurlSource {
  current: Playurl | null = null;
  fetches = 0;

  constructor(
    private readonly fetch: () => Promise<Playurl>,
    private readonly clock: Clock,
  ) {}

  async get(force = false): Promise<Playurl> {
    if (
      force ||
      !this.current ||
      (this.current.deadline !== null && this.current.deadline - epoch(this.clock.now()) < 600)
    ) {
      this.current = await this.fetch();
      this.fetches++;
    }
    return this.current;
  }

  track(key: string): Locator {
    return async (force) => {
      const track = (await this.get(force)).find(key);
      if (!track) throw new StreamGoneError(`track ${key} no longer offered`);
      return remoteTrack(track);
    };
  }

  segment(order: number): Locator {
    return async (force): Promise<RemoteFile> => {
      const segment = (await this.get(force)).durl.find((value) => value.order === order);
      if (!segment) throw new StreamGoneError(`durl segment ${order} no longer offered`);
      return remoteSegment(segment);
    };
  }
}

/** 下载、校验和落盘先完成，再提交轨道；旧轨道保留为历史版本。 */
export class DownloadService {
  constructor(
    private readonly repository: DownloadRepository,
    private readonly client: BiliClient,
    private readonly storage: Storage,
    private readonly clock: Clock,
    private readonly settings: SettingsService,
    private readonly accounts: AccountsService,
    readonly fetcher: RangeFetcher,
    private readonly tools: MediaTools,
  ) {}

  private load(aid: bigint) {
    if (!this.accounts.loggedIn)
      throw new NotLoggedInError('download', -101, 'a logged-in account is required (F-DL-3)');
    const loaded = this.repository.load(aid);
    if (!loaded) throw new DomainError('not_found', `video ${aid} unknown`);

    const runtime = this.settings.runtime(),
      policy = strongestPolicy(runtime.quality_policy, loaded.policies);
    return {
      ...loaded,
      prefs: new Preferences(runtime, policy),
      // 互动视频只保全首分 P，后续用 incomplete_reason 避免将其标成完整归档。
      targets: loaded.interactive ? loaded.pages.slice(0, 1) : loaded.pages,
    };
  }

  private source(page: PageRef, preferences: Preferences, context: Context): PlayurlSource {
    return new PlayurlSource(
      async () =>
        new Playurl(
          optionalObject(
            await this.client.get(`${API}/x/player/wbi/playurl`, {
              // fnval 同时请求 DASH、HDR、4K、Dolby、8K、AV1，实际保留由下载策略决定。
              params: { bvid: page.bvid, cid: page.cid, qn: preferences.request_qn, fnval: 4048, fnver: 0, fourk: 1 },
              signed: true,
              priority: context.priority,
              signal: context.signal,
            }),
          ),
        ),
      this.clock,
    );
  }

  private async checked(source: PlayurlSource, preferences: Preferences, signal?: AbortSignal): Promise<Playurl> {
    const playurl = await source.get();
    if (looksLoggedOut(playurl, preferences)) {
      await this.accounts.checkLogin(signal);
      throw new NotLoggedInError('playurl', -101, 'only guest qualities offered (F-DL-3)');
    }
    return playurl;
  }

  /** 分 P 依次落盘并登记轨道，全部完成后更新归档状态；升级只追加更高画质。 */
  async download(
    aid: bigint,
    options: { upgrade?: boolean; priority?: number; signal?: AbortSignal } = {},
  ): Promise<DownloadReport> {
    const loaded = this.load(aid),
      context = { priority: options.priority ?? 1, signal: options.signal };
    const report: DownloadReport = {
      pages: {},
      accept_quality: {},
      new_tracks: 0,
      incomplete_reason: loaded.interactive ? 'interactive' : null,
      min_qn: null,
    };

    for (const page of loaded.targets)
      report.pages[String(page.cid)] = await this.page(page, loaded.prefs, Boolean(options.upgrade), report, context);

    const qualities = Object.values(report.pages).filter((qn): qn is number => qn !== null);
    report.min_qn = qualities.length ? Math.min(...qualities) : null;
    const pubdate = optionalTime(loaded.video.pubdate),
      now = this.clock.now();
    // 发布两天内可能仍有高画质源待就绪，保留探测任务，不把已取得的低档位当成最终上限。
    const probe = Boolean(
      pubdate &&
      epoch(now) - epoch(pubdate) < 172800 &&
      Object.entries(report.pages).some(
        ([cid, qn]) => qn !== null && higherQuality(report.accept_quality[cid] ?? [], qn, loaded.prefs),
      ),
    );
    this.repository.finish(
      aid,
      report.incomplete_reason,
      Boolean(loaded.targets.length && qualities.length === loaded.targets.length),
      probe,
      now,
    );
    return report;
  }

  /** 同时检查宣称档位和实际可选源，不能只凭 accept_quality 触发无效升级。 */
  async betterAvailable(aid: bigint, signal?: AbortSignal): Promise<boolean> {
    const { targets, prefs } = this.load(aid);
    for (const page of targets) {
      const current = this.repository.primaryQuality(page.cid);
      if (current === null) return true;

      const playurl = await this.checked(this.source(page, prefs, { priority: 3, signal }), prefs, signal);
      if (higherQuality(playurl.accept_quality, current, prefs) && availableQuality(playurl, prefs) > current)
        return true;
    }
    return false;
  }

  private async page(
    page: PageRef,
    preferences: Preferences,
    upgrade: boolean,
    report: DownloadReport,
    context: Context,
  ): Promise<number | null> {
    const current = this.repository.primaryQuality(page.cid);
    if (current !== null && !upgrade) return current;

    const source = this.source(page, preferences, context),
      playurl = await this.checked(source, preferences, context.signal);
    report.accept_quality[String(page.cid)] = playurl.accept_quality;
    let tracks: NewTrack[];

    if (playurl.is_dash) {
      const selection = selectTracks(playurl, preferences);
      if (!selection) throw new NoStreamError(`${page.bvid}/${page.cid}: no selectable video track`);

      const main = new Set([trackKey(selection.video), ...(selection.audio ? [trackKey(selection.audio)] : [])]);
      tracks = [];
      if (current === null || selection.video.id > current)
        for (const track of selection.tracks)
          tracks.push(await this.dash(page, track, source, main.has(trackKey(track)), context.signal));
    } else if (playurl.durl.length)
      tracks =
        current !== null && playurl.quality <= current ? [] : await this.durl(page, playurl, source, context.signal);
    else throw new NoStreamError(`${page.bvid}/${page.cid}: playurl has neither dash nor durl`);

    if (tracks.length) {
      report.new_tracks += this.repository.commit(page.cid, tracks, this.clock.now());
      await this.writeTracks(page, playurl, tracks);
    }

    await fetchSubtitles(this.client, this.storage, page.aid, page.bvid, page.cid, context.priority, context.signal);
    return this.repository.primaryQuality(page.cid);
  }

  private async checkDuration(path: string, page: PageRef, signal?: AbortSignal): Promise<void> {
    const actual = await this.tools.duration(path, signal);
    if (!durationOkay(actual, page.duration)) {
      await discard(path);
      throw new ValidationError(`${basename(path)}: duration ${actual.toFixed(2)}s != ${page.duration}s`);
    }
  }

  private async dash(
    page: PageRef,
    track: DashTrack,
    source: PlayurlSource,
    main: boolean,
    signal?: AbortSignal,
  ): Promise<NewTrack> {
    const final = this.storage.trackPath(page.bvid, page.page_no, page.cid, track.kind, track.id, track.codecid);
    const result: NewTrack = {
      kind: track.kind,
      bili_id: track.id,
      codecid: track.codecid,
      codecs: track.codecs || null,
      bandwidth: track.bandwidth || null,
      width: track.width,
      height: track.height,
      frame_rate: track.frame_rate,
      init_range: track.init_range,
      index_range: track.index_range,
      path: this.storage.relative(final),
      size: 0,
      main,
      source: 'dash',
      description: trackDescription(track),
    };
    // 最终文件在校验后才发布；重试可复用已经落盘、尚未登记数据库的文件。
    if (await exists(final)) {
      result.size = (await stat(final)).size;
      return result;
    }

    const part = join(this.storage.downloadDir(page.cid), `${basename(final)}.part`);
    result.size = await this.fetcher.fetch(part, source.track(trackKey(track)), signal);
    if (!(await verifySegmentBase(part, track.init_range, track.index_range))) {
      await discard(part);
      throw new ValidationError(`${basename(final)}: bytes do not match segment_base`);
    }

    await this.checkDuration(part, page, signal);
    await this.storage.moveIntoPlace(part, final);
    await discard(part);
    return result;
  }

  private async durl(
    page: PageRef,
    playurl: Playurl,
    source: PlayurlSource,
    signal?: AbortSignal,
  ): Promise<NewTrack[]> {
    const directory = this.storage.downloadDir(page.cid),
      parts: string[] = [];
    for (const segment of playurl.durl) {
      const path = join(directory, `durl_${playurl.quality}_${segment.order}.part`);
      await this.fetcher.fetch(path, source.segment(segment.order), signal);
      parts.push(path);
    }

    const merged = join(directory, `durl_${playurl.quality}.mp4`),
      video = join(directory, 'durl_video.m4s'),
      audio = join(directory, 'durl_audio.m4s');
    let tracks: NewTrack[];
    try {
      await this.tools.concat(parts, merged, signal);
      const hasAudio = await this.tools.hasAudio(merged, signal);
      await this.tools.split(merged, video, hasAudio ? audio : null, signal);
      tracks = [await this.durlTrack(page, video, 'video', playurl.quality, signal)];
      if (hasAudio) tracks.push(await this.durlTrack(page, audio, 'audio', 0, signal));
    } finally {
      // 只清理封装中间文件；原始下载分段留到全部成功后再丢弃，失败时仍可复用。
      for (const path of [merged, video, audio]) await rm(path, { force: true });
    }

    for (const part of parts) await discard(part);
    return tracks;
  }

  private async durlTrack(
    page: PageRef,
    path: string,
    kind: TrackKind,
    quality: number,
    signal?: AbortSignal,
  ): Promise<NewTrack> {
    const info = await this.tools.describe(path, kind, signal);
    if (!durationOkay(info.duration, page.duration))
      throw new ValidationError(`${basename(path)}: duration ${info.duration.toFixed(2)}s != ${page.duration}s`);

    const id = kind === 'video' ? quality : durlAudioId(info.bandwidth);
    const final = this.storage.trackPath(page.bvid, page.page_no, page.cid, kind, id, info.codecid);
    if (!(await exists(final))) await this.storage.moveIntoPlace(path, final);
    return {
      kind,
      bili_id: id,
      codecid: info.codecid,
      codecs: info.codecs,
      bandwidth: info.bandwidth,
      width: info.width,
      height: info.height,
      frame_rate: info.frame_rate,
      init_range: info.init_range,
      index_range: info.index_range,
      path: this.storage.relative(final),
      size: (await stat(final)).size,
      main: true,
      source: 'durl',
      description: describeDurl(id, info),
    };
  }

  /** 保留旧文件的抓取描述，主轨道标记从数据库重新同步，再原子替换轨道清单。 */
  private async writeTracks(page: PageRef, playurl: Playurl, tracks: NewTrack[]): Promise<void> {
    const path = this.storage.tracksJsonPath(page.bvid, page.page_no, page.cid),
      previous = new Map<string, JsonObject>();
    if (await exists(path))
      for (const value of array(object(parseJson(await readFile(path, 'utf8'))).tracks)) {
        const entry = object(value);
        previous.set(text(entry.file), entry);
      }

    for (const track of tracks) {
      const name = basename(track.path);
      if (!previous.has(name))
        previous.set(name, {
          file: name,
          kind: track.kind,
          size: track.size,
          source: track.source,
          captured_at: this.clock.now(),
          playurl: playurl.summary(),
          description: track.description,
        });
    }

    const primary = new Map(
      this.repository.tracks(page.cid).map((row) => [basename(text(row.path)), Boolean(row.is_primary)]),
    );

    await this.storage.writeJson(path, {
      aid: page.aid,
      bvid: page.bvid,
      cid: page.cid,
      page_no: page.page_no,
      tracks: [...previous].map(([name, entry]) => ({ ...entry, is_primary: primary.get(name) ?? false })),
    });
  }
}

function describeDurl(id: number, info: TrackInfo): JsonObject {
  return {
    id,
    codecid: info.codecid,
    codecs: info.codecs,
    bandwidth: info.bandwidth,
    mime_type: `${info.kind}/mp4`,
    segment_base: { initialization: info.init_range, index_range: info.index_range },
    ...(info.kind === 'video' ? { width: info.width, height: info.height, frame_rate: info.frame_rate } : {}),
  };
}
