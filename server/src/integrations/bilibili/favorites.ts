import { array, integer, number, object, optionalObject, text, type JsonObject } from '../../shared/json.js';
import { utc } from '../../shared/time.js';
import { API, type BiliClient } from './client.js';

export const unixTime = (value: unknown): string | null =>
  value ? utc(new Date(Math.trunc(number(value)) * 1000)) : null;
export interface FolderInfo {
  media_id: bigint;
  title: string;
  owner_mid: bigint | null;
  attr: number;
  media_count: number;
  mtime: string | null;
}
export interface FavoriteMedia {
  resource_id: bigint;
  resource_type: number;
  bvid: string | null;
  fav_time: string | null;
  attr: number;
  raw: JsonObject;
}
export const favoriteKey = (media: Pick<FavoriteMedia, 'resource_type' | 'resource_id'>): string =>
  `${media.resource_type}:${media.resource_id}`;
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
