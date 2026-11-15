import { array, integer, number, object, optionalObject, text, type JsonObject } from '../../shared/json.js';
import { utc } from '../../shared/time.js';
import { API, type BiliClient } from './client.js';

export const unixTime = (value: unknown): string | null =>
  value ? utc(new Date(Math.trunc(number(value)) * 1000)) : null;

/** 远端收藏夹元信息，attr 保留完整位标记，公开性由最低位判断。 */
export interface FolderInfo {
  media_id: bigint;
  title: string;
  owner_mid: bigint | null;
  attr: number;
  media_count: number;
  mtime: string | null;
}

/** 收藏资源不一定是视频，保留类型与原始摘要用于计数、校准和失效抢救。 */
export interface FavoriteMedia {
  resource_id: bigint;
  resource_type: number;
  bvid: string | null;
  fav_time: string | null;
  attr: number;
  raw: JsonObject;
}

/** 不同资源类型可能复用数字 ID，成员关系必须按类型与 ID 的组合去重。 */
export const favoriteKey = (media: Pick<FavoriteMedia, 'resource_type' | 'resource_id'>): string =>
  `${media.resource_type}:${media.resource_id}`;

/** attr 最低位为私密标志，其他标志位不影响公开性判断。 */
export const publicFolder = (info: FolderInfo): boolean => (info.attr & 1) === 0;

function folder(data: JsonObject): FolderInfo {
  return {
    media_id: integer(data.id),
    title: text(data.title),
    owner_mid: data.mid ? integer(data.mid) : null,
    attr: number(data.attr),
    media_count: number(data.media_count),
    mtime: unixTime(data.mtime),
  };
}

function media(value: unknown): FavoriteMedia {
  const data = object(value);
  return {
    resource_id: integer(data.id),
    resource_type: number(data.type),
    bvid: text(data.bvid || data.bv_id) || null,
    fav_time: unixTime(data.fav_time),
    attr: number(data.attr),
    raw: data,
  };
}

/** 收藏夹接口保留资源类型与失效标记，非视频条目仍参与同步计数。 */
export class FavoritesApi {
  constructor(private readonly client: BiliClient) {}

  async created(mid: bigint, signal?: AbortSignal): Promise<FolderInfo[]> {
    const data = optionalObject(
      await this.client.get(`${API}/x/v3/fav/folder/created/list-all`, {
        params: { up_mid: mid },
        priority: 0,
        signal,
      }),
    );
    return array(data.list).map((value) => folder(object(value)));
  }

  async info(id: bigint, signal?: AbortSignal): Promise<FolderInfo> {
    return folder(
      object(await this.client.get(`${API}/x/v3/fav/folder/info`, { params: { media_id: id }, priority: 0, signal })),
    );
  }

  /** 按远端 mtime 顺序每页取 20 项，不在此剔除失效项或非视频资源。 */
  async page(id: bigint, page: number, signal?: AbortSignal): Promise<{ medias: FavoriteMedia[]; has_more: boolean }> {
    const data = optionalObject(
      await this.client.get(`${API}/x/v3/fav/resource/list`, {
        params: { media_id: id, pn: page, ps: 20, order: 'mtime', type: 0, tid: 0, platform: 'web' },
        priority: 0,
        signal,
      }),
    );
    return { medias: array(data.medias).map(media), has_more: Boolean(data.has_more) };
  }

  /** 完整 ID 列表用于校准成员关系，不替代包含标题和收藏时间的媒体详情页。 */
  async ids(id: bigint, signal?: AbortSignal): Promise<FavoriteMedia[]> {
    return array(
      await this.client.get(`${API}/x/v3/fav/resource/ids`, {
        params: { media_id: id, platform: 'web' },
        priority: 0,
        signal,
      }),
    ).map(media);
  }
}
