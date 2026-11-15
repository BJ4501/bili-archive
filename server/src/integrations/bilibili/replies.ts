import { optionalObject, stringifyJson, text, type JsonObject } from '../../shared/json.js';
import { API, type BiliClient } from './client.js';

/** B 站评论排序枚举：2 为时间，3 为热门，与本地展示排序分开转换。 */
export type ReplyMode = 2 | 3;

/** 显式末页或缺少后续游标均结束遍历，不从页号推测远端 offset。 */
export function nextOffset(data: JsonObject): string | null {
  const cursor = optionalObject(data.cursor);
  return cursor.is_end ? null : text(optionalObject(cursor.pagination_reply).next_offset) || null;
}

/** 视频评论协议入口，主楼按不透明游标翻页，子楼只承担有限预览补抓。 */
export class RepliesApi {
  constructor(private readonly client: BiliClient) {}

  async main(
    aid: bigint,
    offset: string,
    mode: ReplyMode,
    priority: number,
    signal?: AbortSignal,
  ): Promise<JsonObject> {
    // 沿用 Web 评论入口参数，offset 先封装成 JSON 字符串，再参与 WBI 签名。
    const data = await this.client.get(`${API}/x/v2/reply/wbi/main`, {
      params: { oid: aid, type: 1, mode, pagination_str: stringifyJson({ offset }), plat: 1, web_location: 1315875 },
      signed: true,
      priority,
      signal,
    });
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  }

  /** 子楼补抓固定取首十条，不在此递归或遍历所有子页。 */
  async replies(aid: bigint, root: bigint, priority: number, signal?: AbortSignal): Promise<JsonObject> {
    const data = await this.client.get(`${API}/x/v2/reply/reply`, {
      params: { oid: aid, type: 1, root, pn: 1, ps: 10 },
      priority,
      signal,
    });
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  }
}
