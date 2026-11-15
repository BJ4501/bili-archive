import { unixTime } from '../../integrations/bilibili/favorites.js';
import {
  integer,
  number,
  object,
  optionalObject,
  text,
  stringifyJson,
  array,
  type JsonObject,
  type JsonValue,
} from '../../shared/json.js';
import type { RemoteStatus } from './types.js';

/** 统一详情和收藏列表的元数据形状，保留原始响应供归档及离线重建。 */
export interface Snapshot {
  source: 'view' | 'fav_list';
  title: string;
  desc: string;
  pic: string;
  owner_mid: bigint | null;
  owner_name: string;
  owner_face: string;
  pubdate: string | null;
  duration: number | null;
  tags: JsonValue[];
  pages: JsonObject[];
  raw: JsonObject;
}

/** 收藏列表只能提供摘要，不推断其缺失的分 P 和标签。 */
export function snapshot(data: JsonObject, tags: JsonValue[] = [], source: Snapshot['source'] = 'view'): Snapshot {
  const owner = optionalObject(source === 'view' ? data.owner : data.upper);
  return {
    source,
    title: text(data.title),
    desc: text(source === 'view' ? data.desc : data.intro),
    pic: text(source === 'view' ? data.pic : data.cover),
    owner_mid: owner.mid ? integer(owner.mid) : null,
    owner_name: text(owner.name),
    owner_face: text(owner.face),
    pubdate: unixTime(source === 'view' ? data.pubdate : data.pubtime),
    duration: data.duration === undefined || data.duration === null ? null : number(data.duration),
    tags,
    pages: source === 'view' ? array(data.pages).map(object) : [],
    raw: data,
  };
}

/** 只对可见元数据建版本；播放量变化、发布时间与头像变化不触发 revision。 */
export function fingerprint(value: Snapshot): string {
  // 标签顺序变化不构成修订，分 P 顺序则仍参与比较。
  const tags = value.tags
    .map((tag) => {
      if (tag && typeof tag === 'object' && !Array.isArray(tag)) return text(tag.tag_name ?? stringifyJson(tag));
      return text(tag);
    })
    .sort();

  return stringifyJson({
    title: value.title,
    desc: value.desc,
    pic: value.pic,
    owner: [value.owner_mid, value.owner_name],
    tags,
    pages: value.pages.map((page) => [page.cid ?? null, page.part ?? null, page.duration ?? null]),
  });
}

export function storedSnapshot(raw: JsonObject, tags: JsonValue[]): Snapshot {
  return snapshot(
    optionalObject(raw.data),
    raw.source === 'fav_list' ? [] : tags,
    raw.source === 'fav_list' ? 'fav_list' : 'view',
  );
}

export const DEFAULT_CODE_MAP: Record<string, RemoteStatus> = {
  '-404': 'deleted',
  '62002': 'invisible',
  '62004': 'reviewing',
  '62012': 'invisible',
  '-10403': 'region_locked',
};

/** 未知错误返回 null，由上层按请求失败处理，不能据此写入视频失效状态。 */
export function statusFromView(
  code: number | null,
  data: JsonValue,
  codes: Record<string, RemoteStatus>,
): RemoteStatus | null {
  if (code !== null && code !== 0) return codes[String(code)] ?? null;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;

  if (text(data.redirect_url).includes('bangumi')) return 'converted_pgc';
  if (data.is_upower_exclusive) return 'charge_only';
  const rights = optionalObject(data.rights);
  return rights.ugc_pay || rights.arc_pay ? 'paid' : 'normal';
}

/** changed 仅在已确认的远端状态发生变化时为 true，不能与 confirmed 混用。 */
export interface Observation {
  status: RemoteStatus;
  confirmed: boolean;
  changed: boolean;
}

/** 正常状态立即恢复；异常连续两次一致才确认，避免把瞬时失败写成失效。 */
export function observe(
  previous: { remote_status: RemoteStatus; remote_status_candidate: RemoteStatus | null; remote_status_hits: number },
  seen: RemoteStatus,
): { observation: Observation; state: typeof previous } {
  if (seen === 'normal')
    return {
      observation: { status: seen, confirmed: true, changed: previous.remote_status !== seen },
      state: { remote_status: seen, remote_status_candidate: null, remote_status_hits: 0 },
    };

  const hits = previous.remote_status_candidate === seen ? previous.remote_status_hits + 1 : 1;
  const confirmed = hits >= 2 || previous.remote_status === seen;
  return {
    observation: { status: seen, confirmed, changed: confirmed && previous.remote_status !== seen },
    state: {
      remote_status: confirmed ? seen : previous.remote_status,
      remote_status_candidate: seen,
      remote_status_hits: hits,
    },
  };
}
