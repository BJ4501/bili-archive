import { optionalObject, stringifyJson, text, type JsonObject } from '../../shared/json.js';
import { API, type BiliClient } from './client.js';

export type ReplyMode = 2 | 3;
export function nextOffset(data: JsonObject): string | null {
  const cursor = optionalObject(data.cursor);
  return cursor.is_end ? null : text(optionalObject(cursor.pagination_reply).next_offset) || null;
}
export class RepliesApi {
  constructor(private readonly client: BiliClient) {}
  async main(
    aid: bigint,
    offset: string,
    mode: ReplyMode,
    priority: number,
    signal?: AbortSignal,
  ): Promise<JsonObject> {
    const data = await this.client.get(`${API}/x/v2/reply/wbi/main`, {
      params: { oid: aid, type: 1, mode, pagination_str: stringifyJson({ offset }), plat: 1, web_location: 1315875 },
      signed: true,
      priority,
      signal,
    });
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  }
  async replies(aid: bigint, root: bigint, priority: number, signal?: AbortSignal): Promise<JsonObject> {
    const data = await this.client.get(`${API}/x/v2/reply/reply`, {
      params: { oid: aid, type: 1, root, pn: 1, ps: 10 },
      priority,
      signal,
    });
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  }
}
