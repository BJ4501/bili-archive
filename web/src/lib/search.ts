import type { LocationQuery, RouteLocationRaw } from 'vue-router'
import type { CommentHit, DanmakuHit, Highlight, SearchType } from '../api/types'

export const SEARCH_PAGE_SIZE = 20

export interface SearchState {
  q: string
  type: SearchType
  page: number
}

export interface Segment {
  text: string
  hit: boolean
}

const first = (value: LocationQuery[string] | undefined): string => {
  const v = Array.isArray(value) ? value[0] : value
  return typeof v === 'string' ? v : ''
}

export function parseSearchQuery(query: LocationQuery): SearchState {
  const page = Number(first(query.page))
  return {
    q: first(query.q).trim(),
    type: first(query.type) === 'comment' ? 'comment' : 'danmaku',
    page: Number.isSafeInteger(page) && page >= 1 ? page : 1,
  }
}

export function toSearchQuery(state: SearchState): Record<string, string> {
  const query: Record<string, string> = { type: state.type }
  if (state.q) query.q = state.q
  if (state.page > 1) query.page = String(state.page)
  return query
}

export function highlightSegments(content: string, highlights: Highlight[]): Segment[] {
  const chars = Array.from(content)
  const segments: Segment[] = []
  const push = (from: number, to: number, hit: boolean): void => {
    if (to > from) segments.push({ text: chars.slice(from, to).join(''), hit })
  }
  let pos = 0
  for (const [start, end] of [...highlights].sort((a, b) => a[0] - b[0])) {
    const from = Math.max(start, pos)
    const to = Math.min(end, chars.length)
    if (to <= from) continue
    push(pos, from, false)
    push(from, to, true)
    pos = to
  }
  push(pos, chars.length, false)
  return segments
}

export const danmakuSeconds = (hit: DanmakuHit): number => Math.floor(hit.progress_ms / 1000)

export const danmakuLink = (hit: DanmakuHit): RouteLocationRaw => ({
  name: 'watch',
  params: { bvid: hit.bvid },
  query: { cid: hit.cid, t: String(danmakuSeconds(hit)) },
})

export const commentLink = (hit: CommentHit): RouteLocationRaw => ({
  name: 'watch',
  params: { bvid: hit.bvid },
  hash: '#comments-title',
})
