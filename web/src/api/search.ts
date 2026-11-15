import { api } from './client';
import type { SearchResult, SearchType } from './types';

/** 已规范化的内容搜索条件；page 从 1 开始，搜索类型决定结果结构。 */
export interface SearchParams {
  q: string;
  type: SearchType;
  page: number;
  page_size: number;
}

/** 搜索归档弹幕或评论，返回纯文本和码点高亮区间，不接收 HTML 片段。 */
export const searchContent = (params: SearchParams, signal?: AbortSignal) =>
  api.get<SearchResult>('/api/search', { ...params }, signal);
