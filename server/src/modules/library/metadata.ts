import { stat } from 'node:fs/promises';
import { array, integer, optionalObject, text, type JsonObject, type JsonValue } from '../../shared/json.js';
import { dbTime, optionalTime, type Clock } from '../../shared/time.js';
import type { Mutex } from '../../shared/async.js';
import type { Storage } from '../../infrastructure/storage/storage.js';
import { jsonColumn } from '../../infrastructure/database/codec.js';
import { API, endpointOf, type BiliClient } from '../../integrations/bilibili/client.js';
import { BiliApiError, TransportError } from '../../integrations/bilibili/errors.js';
import { PermanentJobError } from '../../jobs/types.js';
import type { SettingsService } from '../settings/service.js';
import { DEFAULT_CODE_MAP, observe, snapshot, statusFromView, storedSnapshot, type Observation } from './snapshot.js';
import type { LibraryRepository } from './repository.js';
import { REMOTE_STATUSES, type RemoteStatus } from './types.js';

/** fetched 仅指取得详情响应；downloadable 还要求本次状态正常，收藏摘要不算下载依据。 */
export interface MetadataResult {
  aid: bigint;
  bvid: string;
  observation: Observation;
  fetched: boolean;
  downloadable: boolean;
  revision_id: bigint | null;
  new_revision: boolean;
  cids: bigint[];
}

const https = (url: string) => (url.startsWith('//') ? `https:${url}` : url.replace(/^http:\/\//, 'https://'));
async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** 网络与归档 I/O 不跨越 SQLite 事务；状态确认、分 P、版本和调度一次提交。 */
export class MetadataService {
  constructor(
    private readonly repository: LibraryRepository,
    private readonly client: BiliClient,
    private readonly storage: Storage,
    private readonly settings: SettingsService,
    private readonly clock: Clock,
    private readonly mutation: Mutex,
  ) {}

  /** 详情不可用时可保全收藏摘要；未知状态码仍报错，不将失败当成已确认失效。 */
  async refresh(
    aid: bigint,
    bvid: string,
    options: { priority?: number; fallback?: JsonObject; signal?: AbortSignal } = {},
  ): Promise<MetadataResult> {
    const priority = options.priority ?? 0,
      signal = options.signal;
    // view 的业务状态码由本模块映射，不使用客户端的通用业务错误判断。
    const response = await this.client.call('GET', `${API}/x/web-interface/wbi/view`, {
      params: { bvid },
      signed: true,
      check: false,
      priority,
      signal,
    });

    const codes = { ...DEFAULT_CODE_MAP };
    for (const [key, value] of Object.entries(optionalObject(this.settings.value('remote_status.code_map')))) {
      if (!REMOTE_STATUSES.includes(value as RemoteStatus)) throw new TypeError('invalid remote status mapping');
      codes[String(integer(key))] = value as RemoteStatus;
    }
    const status = statusFromView(response.code, response.data, codes);
    if (!status)
      throw new BiliApiError('view', response.code || -1, text(response.payload?.message, 'unmapped view response'));

    const data =
      response.code === 0 && response.data && typeof response.data === 'object' && !Array.isArray(response.data)
        ? response.data
        : null;
    let captured = options.fallback ? snapshot(options.fallback, [], 'fav_list') : null;
    if (data) {
      let tags: JsonValue[];
      try {
        tags = array(await this.client.get(`${API}/x/tag/archive/tags`, { params: { bvid }, priority, signal }));
      } catch (error) {
        if (!(error instanceof BiliApiError)) throw error;
        this.client.logger.info({ bvid, code: error.code }, 'tags unavailable');
        tags = [];
      }
      captured = snapshot(data, tags);
      aid = data.aid ? integer(data.aid) : aid;
    }

    const value = captured,
      fetched = value?.source === 'view';
    // 与手动删除共用异步锁，网络返回后重查排除记录，避免旧响应重新创建已删除视频。
    const result = await this.mutation.run(async (): Promise<MetadataResult> => {
      if (this.repository.excluded(aid)) throw new PermanentJobError('video is excluded from sync');

      const now = this.clock.now();
      // 先保全 revision 文件；数据库提交失败留下的文件仍可由重建工具恢复。
      if (value && this.repository.needsRevision(aid, value))
        await this.storage.writeJson(this.storage.revisionPath(bvid, now), {
          captured_at: now,
          source: value.source,
          data: value.raw,
          tags: value.tags,
        });

      signal?.throwIfAborted();
      return this.repository.transaction(() => {
        this.repository.ensureVideo(aid, bvid, now);
        const { observation, state } = observe(this.repository.observation(aid), status);
        this.repository.patchVideo(aid, { ...state, last_checked_at: dbTime(now) });
        const revision = value
          ? this.repository.saveSnapshot(aid, value, now)
          : { revision_id: null, new_revision: false, cids: [] };
        this.repository.touchMetadata(aid, observation, now, fetched);
        return {
          aid,
          bvid: text(this.repository.video(aid)!.bvid),
          observation,
          fetched,
          downloadable: fetched && status === 'normal',
          ...revision,
        };
      });
    });

    await this.assets(result, signal);
    return result;
  }

  private async download(url: string, signal?: AbortSignal): Promise<Buffer> {
    try {
      const response = await this.client.cdn(https(url), { signal });
      if (response.status !== 200) {
        await response.body.dump();
        throw new TransportError(`${endpointOf(https(url))}: HTTP ${response.status}`);
      }
      return await response.buffer();
    } catch (error) {
      if (signal?.aborted || error instanceof TransportError) throw error;
      throw new TransportError(`${endpointOf(https(url))}: ${error instanceof Error ? error.name : 'request failed'}`);
    }
  }

  private async assets(result: MetadataResult, signal?: AbortSignal): Promise<void> {
    const revision = this.repository.latest(result.aid),
      video = this.repository.video(result.aid);
    const user = video?.owner_mid ? this.repository.user(integer(video.owner_mid)) : undefined;
    try {
      if (revision && (!revision.cover_path || !(await isFile(this.storage.resolve(text(revision.cover_path)))))) {
        const value = storedSnapshot(
          optionalObject(jsonColumn(revision.raw_json)),
          array(jsonColumn(revision.tags_json)),
        );
        if (value.pic) {
          const path = this.storage.coverPath(result.bvid, optionalTime(revision.captured_at)!);
          await this.storage.writeBytes(path, await this.download(value.pic, signal));
          this.repository.cover(integer(revision.id), this.storage.relative(path));
        }
      }

      if (user?.face_url && (!user.face_path || !(await isFile(this.storage.resolve(text(user.face_path)))))) {
        const path = this.storage.avatarPath(integer(user.mid)),
          url = text(user.face_url);
        await this.storage.writeBytes(path, await this.download(url, signal));
        this.repository.avatar(integer(user.mid), url, this.storage.relative(path));
      }
    } catch (error) {
      // 非可下载视频允许远端图片失效；正常视频仍上抛下载错误以便任务重试。
      if (!(error instanceof TransportError) || result.downloadable) throw error;
      this.client.logger.info({ bvid: result.bvid, error: error.message }, 'assets unavailable');
    }
  }
}
