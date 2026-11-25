import {
  array,
  integer,
  number,
  object,
  optionalObject,
  text,
  type JsonObject,
  type JsonValue,
} from '../../shared/json.js';
import { API, type BiliClient } from './client.js';
import { unixTime } from './favorites.js';
import { av2bv } from './identity.js';

export const SUBSCRIPTION_KINDS = ['uploader', 'season', 'series'] as const;
export type SubscriptionKind = (typeof SUBSCRIPTION_KINDS)[number];

/** 订阅来源；uploader 没有独立列表 ID，remote_id 固定为 0。 */
export interface SpaceTarget {
  kind: SubscriptionKind;
  mid: bigint;
  remote_id: bigint;
}

/** 空间列表中的视频摘要；字段少于详情接口，只用于发现和抢救兜底。 */
export interface SpaceVideo {
  aid: bigint;
  bvid: string;
  pubdate: string | null;
  title: string;
  desc: string;
  cover: string;
  duration: number | null;
  owner_mid: bigint;
}

export interface SpacePage {
  videos: SpaceVideo[];
  total: number;
  has_more: boolean;
  title: string | null;
}

export const SPACE_PAGE_SIZE = 30;

const positive = (value: string | null | undefined): bigint | null =>
  value && /^[1-9]\d{0,18}$/.test(value) ? BigInt(value) : null;

/** 接受 UID、空间主页、合集与系列链接；收藏夹等其他子页面返回 null，避免误订阅整个 UP 主。 */
export function parseSpaceTarget(input: string): SpaceTarget | null {
  const raw = input.trim();
  const direct = positive(raw);
  if (direct) return { kind: 'uploader', mid: direct, remote_id: 0n };

  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (url.hostname !== 'space.bilibili.com') return null;

  const [first, ...rest] = url.pathname.split('/').filter(Boolean);
  const mid = positive(first);
  if (!mid) return null;

  const path = rest.join('/');
  if (['', 'video', 'upload', 'upload/video'].includes(path)) return { kind: 'uploader', mid, remote_id: 0n };

  let kind: SubscriptionKind | null = null,
    id: bigint | null = null;
  if (rest[0] === 'lists' && rest.length === 2) {
    const type = url.searchParams.get('type');
    kind = type === 'season' || type === 'series' ? type : null;
    id = positive(rest[1]);
  } else if (path === 'channel/collectiondetail' || path === 'channel/seriesdetail') {
    kind = path === 'channel/collectiondetail' ? 'season' : 'series';
    id = positive(url.searchParams.get('sid'));
  }

  return kind && id ? { kind, mid, remote_id: id } : null;
}

// 投稿列表只给 "mm:ss" 或 "h:mm:ss" 形式的时长。
function clockSeconds(value: JsonValue | undefined): number | null {
  const parts = text(value).split(':');
  if (!parts.every((part) => /^\d+$/.test(part))) return null;
  return parts.reduce((total, part) => total * 60 + Number(part), 0);
}

function video(value: JsonValue, mid: bigint): SpaceVideo {
  const data = object(value),
    aid = integer(data.aid),
    owner = data.mid || data.upMid;
  return {
    aid,
    bvid: text(data.bvid) || av2bv(aid),
    pubdate: unixTime(data.pubdate ?? data.created),
    title: text(data.title),
    desc: text(data.description ?? data.desc),
    cover: text(data.pic),
    duration: data.duration == null ? clockSeconds(data.length) : number(data.duration),
    owner_mid: owner ? integer(owner) : mid,
  };
}

function page(data: JsonObject, items: JsonValue | undefined, number_: number, mid: bigint, total: number): SpacePage {
  const videos = array(items ?? []).map((item) => video(item, mid));
  return { videos, total, has_more: videos.length > 0 && number_ * SPACE_PAGE_SIZE < total, title: null };
}

/** UP 主投稿、合集和系列的只读接口；风控、限流与签名沿用 BiliClient。 */
export class SpaceApi {
  constructor(private readonly client: BiliClient) {}

  private async get(
    path: string,
    params: Record<string, string | number | bigint>,
    signal?: AbortSignal,
    signed = false,
  ) {
    return optionalObject(await this.client.get(`${API}${path}`, { params, priority: 0, signal, signed }));
  }

  async uploaderName(mid: bigint, signal?: AbortSignal): Promise<string> {
    const data = await this.get('/x/web-interface/card', { mid }, signal);
    return text(optionalObject(data.card).name);
  }

  async seriesInfo(id: bigint, signal?: AbortSignal): Promise<{ title: string; mid: bigint | null }> {
    const meta = optionalObject((await this.get('/x/series/series', { series_id: id }, signal)).meta);
    return { title: text(meta.name), mid: meta.mid ? integer(meta.mid) : null };
  }

  /** 投稿与系列按发布时间倒序；合集按合集内顺序返回，调用方不能据时间提前停止。 */
  async page(target: SpaceTarget, index: number, signal?: AbortSignal): Promise<SpacePage> {
    const { kind, mid, remote_id } = target;
    if (kind === 'uploader') {
      const data = await this.get(
        '/x/space/wbi/arc/search',
        { mid, pn: index, ps: SPACE_PAGE_SIZE, order: 'pubdate' },
        signal,
        true,
      );
      return page(data, optionalObject(data.list).vlist, index, mid, number(optionalObject(data.page).count ?? 0));
    }

    if (kind === 'season') {
      const data = await this.get(
        '/x/polymer/web-space/seasons_archives_list',
        { mid, season_id: remote_id, page_num: index, page_size: SPACE_PAGE_SIZE },
        signal,
      );
      const meta = optionalObject(data.meta);
      return {
        ...page(data, data.archives, index, mid, number(optionalObject(data.page).total ?? 0)),
        title: text(meta.title || meta.name) || null,
      };
    }

    const data = await this.get(
      '/x/series/archives',
      { mid, series_id: remote_id, pn: index, ps: SPACE_PAGE_SIZE, sort: 'desc', only_normal: 'true' },
      signal,
    );
    return page(data, data.archives, index, mid, number(optionalObject(data.page).total ?? 0));
  }
}
