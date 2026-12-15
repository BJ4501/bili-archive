import type { Query } from '@/shared/lib/query';
import type { CommentHit, DanmakuHit, Highlight, SearchType } from '@/api/types';

export const SEARCH_PAGE_SIZE = 20;

/** 可由 URL 恢复的搜索状态，与输入框尚未提交的草稿分开。 */
export interface SearchState {
  q: string;
  type: SearchType;
  page: number;
}

/** 纯文本片段及命中标记，由 React 渲染，不拼接高亮 HTML。 */
export interface Segment {
  text: string;
  hit: boolean;
}

const first = (value: Query[string]): string => {
  const v = Array.isArray(value) ? value[0] : value;
  return typeof v === 'string' ? v : '';
};

/** 从 URL 读取搜索状态，未知类型回退到弹幕，非法页码回退到第一页。 */
export function parseSearchQuery(query: Query): SearchState {
  const page = Number(first(query.page));
  return {
    q: first(query.q).trim(),
    type: first(query.type) === 'comment' ? 'comment' : 'danmaku',
    page: Number.isSafeInteger(page) && page >= 1 ? page : 1,
  };
}

/** 搜索类型始终写入 URL，空关键词和默认页码省略。 */
export function toSearchQuery(state: SearchState): Record<string, string> {
  const query: Record<string, string> = { type: state.type };
  if (state.q) query.q = state.q;
  if (state.page > 1) query.page = String(state.page);

  return query;
}

/** 按码点区间拆分纯文本；裁剪越界和重叠部分，跳过空区间。 */
export function highlightSegments(content: string, highlights: Highlight[]): Segment[] {
  // 服务端使用 Unicode 码点偏移，直接 slice 字符串会拆开 emoji 等代理对。
  const chars = Array.from(content);
  const segments: Segment[] = [];
  const push = (from: number, to: number, hit: boolean): void => {
    if (to > from) segments.push({ text: chars.slice(from, to).join(''), hit });
  };

  let pos = 0;
  for (const [start, end] of [...highlights].sort((a, b) => a[0] - b[0])) {
    const from = Math.max(start, pos);
    const to = Math.min(end, chars.length);
    if (to <= from) continue;

    push(pos, from, false);
    push(from, to, true);
    pos = to;
  }

  push(pos, chars.length, false);
  return segments;
}

export const danmakuSeconds = (hit: DanmakuHit): number => Math.floor(hit.progress_ms / 1000);

/** 固定命中的 cid 并向下取整跳转秒数，避免切到其他版本或越过命中弹幕。 */
export const danmakuLink = (hit: DanmakuHit): string =>
  `/watch/${encodeURIComponent(hit.bvid)}?${new URLSearchParams({ cid: hit.cid, t: String(danmakuSeconds(hit)) })}`;

export const commentLink = (hit: CommentHit): string =>
  `/watch/${encodeURIComponent(hit.bvid)}#comment-${encodeURIComponent(hit.rpid)}`;

export function searchExcerpt({ content, highlights }: Pick<CommentHit, 'content' | 'highlights'>) {
  const chars = Array.from(content);
  if (chars.length <= 150 && content.split('\n').length <= 5) return null;
  const [first, end] = highlights[0] ?? [0, 0];
  const start = Math.max(0, first - 45);
  const stop = Math.min(chars.length, Math.max(start + 140, end));
  const offset = start - (start > 0 ? 1 : 0);
  return {
    content:
      (start ? '…' : '') +
      chars
        .slice(start, stop)
        .join('')
        .replace(/[\r\n]/g, ' ') +
      (stop < chars.length ? '…' : ''),
    highlights: highlights.map(([a, b]): Highlight => [a - offset, b - offset]),
  };
}
