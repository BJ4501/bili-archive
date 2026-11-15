import { scalar } from '../../infrastructure/database/codec.js';
import { isBvid } from '../../integrations/bilibili/identity.js';
import { DomainError } from '../../shared/errors.js';
import { text, type JsonObject } from '../../shared/json.js';
import { epoch, optionalTime } from '../../shared/time.js';
import type { SearchQuery, SearchRepository } from './repository.js';

/** 返回 Unicode 码点偏移，不返回 HTML；多码点小写映射保持原字符以免高亮错位。 */
export function highlights(content: string, query: string): number[][] {
  const fold = (value: string) =>
    [...value]
      .map((char) => {
        const lower = char.toLowerCase();
        return [...lower].length === 1 ? lower : char;
      })
      .join('');

  const haystack = fold(content),
    needle = fold(query),
    spans: number[][] = [];
  if (!needle) return spans;

  for (let index = haystack.indexOf(needle); index >= 0; index = haystack.indexOf(needle, index + needle.length)) {
    // indexOf 返回 UTF-16 下标，响应协议要求转换为 Unicode 码点下标。
    const start = [...haystack.slice(0, index)].length;
    spans.push([start, start + [...needle].length]);
  }

  return spans;
}

/** 校验搜索条件并生成纯文本命中，计数超过上限时单独标记 total_capped。 */
export class SearchService {
  constructor(private readonly repository: SearchRepository) {}

  search(input: SearchQuery): JsonObject {
    const query = { ...input, q: input.q.trim() };
    if (!query.q) throw new DomainError('invalid', 'empty query');
    if (query.bvid !== undefined && !isBvid(query.bvid)) throw new DomainError('invalid', 'invalid bvid');

    const { rows, total } = this.repository.search(query);
    const items = rows.map((row): JsonObject => {
      const common = {
        bvid: text(row.bvid),
        content: text(row.content),
        highlights: highlights(text(row.content), query.q),
        ctime: row.ctime ? Math.trunc(epoch(optionalTime(row.ctime)!)) : null,
        title: text(row.video_title),
      };
      return query.type === 'danmaku'
        ? {
            ...common,
            dmid: String(row.dmid),
            cid: String(row.cid),
            aid: String(row.aid),
            page_no: scalar(row.page_no),
            progress_ms: scalar(row.progress_ms),
          }
        : {
            ...common,
            rpid: String(row.rpid),
            aid: String(row.oid),
            root: String(row.root),
            mid: row.mid === null ? null : String(row.mid),
            uname: text(row.uname),
            like: scalar(row.like),
          };
    });

    return {
      q: query.q,
      type: query.type,
      page: query.page,
      page_size: query.page_size,
      total: Math.min(total, 1000),
      total_capped: total > 1000,
      items,
    };
  }
}
