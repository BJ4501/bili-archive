// F-US-6 proxy mode: track bytes fetched through GM_xmlhttpRequest. Small player ranges are
// widened to one chunk; the rest of the chunk stays in an LRU cache (and in-flight chunks are
// shared) so the following ranges need no new GM request.

import {
  formatRange,
  parseContentRange,
  parseRange,
  slicePart,
  widenRange,
  type ByteRange,
  type Part,
} from '../shared/range'
import type { MediaResult } from './nas'

export const CACHE_LIMIT = 32 * 1024 * 1024
const DEFAULT_TYPE = 'application/octet-stream'

export interface MediaReply {
  status: number
  headers: Record<string, string>
  buf: ArrayBuffer
}

export type FetchMedia = (trackId: number, range: string | null) => Promise<MediaResult>

interface Pending {
  id: number
  range: ByteRange
  part: Promise<Part | null>
}

export class PartCache {
  private readonly parts = new Map<string, Part & { id: number }>()
  private size = 0

  constructor(private readonly limit = CACHE_LIMIT) {}

  get bytes(): number {
    return this.size
  }

  find(id: number, want: ByteRange): MediaReply | null {
    for (const [key, part] of this.parts) {
      if (part.id !== id) continue
      const reply = slicePart(part, want)
      if (!reply) continue
      this.parts.delete(key)
      this.parts.set(key, part)
      return reply
    }
    return null
  }

  put(id: number, part: Part): void {
    const size = part.buf.byteLength
    if (size > this.limit) return
    const key = `${id}:${part.start}-${part.end}`
    const old = this.parts.get(key)
    if (old) this.size -= old.buf.byteLength
    this.parts.delete(key)
    this.parts.set(key, { ...part, id })
    this.size += size
    for (const [k, p] of this.parts) {
      if (this.size <= this.limit) break
      this.parts.delete(k)
      this.size -= p.buf.byteLength
    }
  }
}

function toPart(result: MediaResult): Part | null {
  const type = result.headers['content-type'] ?? DEFAULT_TYPE
  if (result.status === 200) {
    const size = result.buf.byteLength
    return size > 0 ? { start: 0, end: size - 1, total: size, type, buf: result.buf } : null
  }
  if (result.status !== 206) return null
  const range = parseContentRange(result.headers['content-range'])
  if (!range || range.total === null || range.end - range.start + 1 !== result.buf.byteLength) return null
  return { start: range.start, end: range.end, total: range.total, type, buf: result.buf }
}

export class MediaProxy {
  private readonly cache: PartCache
  private readonly pending = new Set<Pending>()

  constructor(
    private readonly fetchMedia: FetchMedia,
    private readonly chunk: number,
    cacheLimit = CACHE_LIMIT,
  ) {
    this.cache = new PartCache(cacheLimit)
  }

  async get(id: number, header: string | null): Promise<MediaReply> {
    const want = header === null ? null : parseRange(header)
    if (!want) return this.fetchMedia(id, header)
    const cached = this.cache.find(id, want)
    if (cached) return cached
    for (const entry of this.pending) {
      if (entry.id !== id || !within(want, entry.range)) continue
      const part = await entry.part
      const reply = part && slicePart(part, want)
      if (reply) return reply
    }
    return this.fetchChunk(id, want)
  }

  private async fetchChunk(id: number, want: ByteRange): Promise<MediaReply> {
    const range = widenRange(want, this.chunk)
    const result = this.fetchMedia(id, formatRange(range))
    const entry: Pending = { id, range, part: result.then(toPart, () => null) }
    this.pending.add(entry)
    try {
      const part = await entry.part
      const reply = part && slicePart(part, want)
      if (!part || !reply) return await result
      if (part.buf.byteLength > reply.buf.byteLength) this.cache.put(id, part)
      return reply
    } finally {
      this.pending.delete(entry)
    }
  }
}

function within(want: ByteRange, range: ByteRange): boolean {
  if (want.start < range.start) return false
  if (range.end === null) return true
  return want.end !== null && want.end <= range.end
}
