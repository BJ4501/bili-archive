// F-US-6 proxy mode: byte-range arithmetic for track requests. Player ranges smaller than the
// chunk are widened to one chunk (the rest is cached); larger or open ranges are fetched as-is.

export const MB = 1024 * 1024
export const MIN_CHUNK = MB
export const DEFAULT_CHUNK = 2 * MB

/** Inclusive byte range; `end === null` means "to the end of the file". */
export interface ByteRange {
  start: number
  end: number | null
}

export interface Part {
  start: number
  end: number
  total: number
  type: string
  buf: ArrayBuffer
}

export interface PartialReply {
  status: 206
  headers: Record<string, string>
  buf: ArrayBuffer
}

const RANGE = /^bytes=(\d{1,15})-(\d{1,15})?$/
const CONTENT_RANGE = /^bytes (\d{1,15})-(\d{1,15})\/(\d{1,15}|\*)$/

export function parseRange(header: string): ByteRange | null {
  const m = RANGE.exec(header.trim())
  if (!m) return null
  const start = Number(m[1])
  const end = m[2] === undefined ? null : Number(m[2])
  return end !== null && end < start ? null : { start, end }
}

export function formatRange(range: ByteRange): string {
  return `bytes=${range.start}-${range.end ?? ''}`
}

/** The range to fetch from the NAS for a player range. */
export function widenRange(want: ByteRange, chunk: number): ByteRange {
  if (want.end === null || want.end - want.start + 1 >= chunk) return want
  return { start: want.start, end: want.start + chunk - 1 }
}

export function parseContentRange(value: string | undefined): { start: number; end: number; total: number | null } | null {
  const m = value ? CONTENT_RANGE.exec(value.trim()) : null
  if (!m) return null
  const start = Number(m[1])
  const end = Number(m[2])
  if (end < start) return null
  return { start, end, total: m[3] === '*' ? null : Number(m[3]) }
}

/** `want` clipped to the file, or null when it starts past the end. */
export function clipRange(want: ByteRange, total: number): { start: number; end: number } | null {
  if (want.start >= total) return null
  const end = want.end === null ? total - 1 : Math.min(want.end, total - 1)
  return { start: want.start, end }
}

export function covers(part: Part, want: ByteRange): boolean {
  const clipped = clipRange(want, part.total)
  return clipped !== null && part.start <= clipped.start && clipped.end <= part.end
}

export function partialHeaders(start: number, end: number, total: number, type: string): Record<string, string> {
  return {
    'content-range': `bytes ${start}-${end}/${total}`,
    'content-length': String(end - start + 1),
    'content-type': type,
    'accept-ranges': 'bytes',
  }
}

/** 206 reply for `want` cut out of a cached/fetched part; null if the part does not cover it. */
export function slicePart(part: Part, want: ByteRange): PartialReply | null {
  if (!covers(part, want)) return null
  const { start, end } = clipRange(want, part.total)!
  const buf = part.buf.slice(start - part.start, end - part.start + 1)
  return { status: 206, headers: partialHeaders(start, end, part.total, part.type), buf }
}
