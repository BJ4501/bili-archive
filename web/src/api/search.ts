import { api } from './client';
import type { SearchResult, SearchType } from './types';

export interface SearchParams {
  q: string;
  type: SearchType;
  page: number;
  page_size: number;
}

export const searchContent = (params: SearchParams, signal?: AbortSignal) =>
  api.get<SearchResult>('/api/search', { ...params }, signal);
