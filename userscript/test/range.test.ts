import { describe, expect, it } from 'vitest'
import {
  MB,
  clipRange,
  covers,
  formatRange,
  parseContentRange,
  parseRange,
  partialHeaders,
  slicePart,
  widenRange,
  type Part,
} from '../src/shared/range'

const bytes = (start: number, end: number): ArrayBuffer => {
  const u8 = new Uint8Array(end - start + 1)
  for (let i = 0; i < u8.length; i++) u8[i] = (start + i) % 251
  return u8.buffer
}

describe('parseRange', () => {
  it.each([
    ['bytes=0-1023', { start: 0, end: 1023 }],
    ['bytes=100-', { start: 100, end: null }],
    [' bytes=5-5 ', { start: 5, end: 5 }],
  ])('%s', (header, range) => {
    expect(parseRange(header)).toEqual(range)
    expect(formatRange(range)).toBe(header.trim())
  })

  it.each(['bytes=-500', 'bytes=0-1,5-9', 'bytes=10-2', 'items=0-1', 'bytes=a-b', ''])('rejects %j', (header) => {
    expect(parseRange(header)).toBeNull()
  })
})

describe('widenRange', () => {
  const chunk = 2 * MB

  it('widens a small range to one chunk from its start', () => {
    expect(widenRange({ start: 0, end: 797 }, chunk)).toEqual({ start: 0, end: chunk - 1 })
    expect(widenRange({ start: 5000, end: 5000 }, chunk)).toEqual({ start: 5000, end: 5000 + chunk - 1 })
  })

  it('never splits a range of at least one chunk', () => {
    expect(widenRange({ start: 10, end: 10 + chunk - 1 }, chunk)).toEqual({ start: 10, end: 10 + chunk - 1 })
    expect(widenRange({ start: 0, end: 5 * MB }, chunk)).toEqual({ start: 0, end: 5 * MB })
  })

  it('keeps open ranges open', () => {
    expect(widenRange({ start: 42, end: null }, chunk)).toEqual({ start: 42, end: null })
  })
})

describe('parseContentRange', () => {
  it('reads start, end and total', () => {
    expect(parseContentRange('bytes 0-2097151/3276222')).toEqual({ start: 0, end: 2097151, total: 3276222 })
    expect(parseContentRange('bytes 7-9/*')).toEqual({ start: 7, end: 9, total: null })
  })

  it.each([undefined, '', 'bytes */100', 'bytes 9-7/100', 'bytes 0-1'])('rejects %j', (value) => {
    expect(parseContentRange(value)).toBeNull()
  })
})

describe('clipRange', () => {
  it('clips to the file size', () => {
    expect(clipRange({ start: 0, end: 999 }, 500)).toEqual({ start: 0, end: 499 })
    expect(clipRange({ start: 100, end: null }, 500)).toEqual({ start: 100, end: 499 })
    expect(clipRange({ start: 500, end: 600 }, 500)).toBeNull()
  })
})

describe('206 construction', () => {
  const part: Part = { start: 1000, end: 2999, total: 10_000, type: 'video/mp4', buf: bytes(1000, 2999) }

  it('builds the headers with the NAS total', () => {
    expect(partialHeaders(0, 1023, 3276222, 'audio/mp4')).toEqual({
      'content-range': 'bytes 0-1023/3276222',
      'content-length': '1024',
      'content-type': 'audio/mp4',
      'accept-ranges': 'bytes',
    })
  })

  it('cuts the requested bytes out of a wider part', () => {
    const reply = slicePart(part, { start: 1500, end: 1599 })!
    expect(reply.status).toBe(206)
    expect(reply.headers['content-range']).toBe('bytes 1500-1599/10000')
    expect(reply.headers['content-length']).toBe('100')
    expect(new Uint8Array(reply.buf)).toEqual(new Uint8Array(bytes(1500, 1599)))
    expect(part.buf.byteLength).toBe(2000)
  })

  it('serves the whole part and clips at the end of the file', () => {
    const tail: Part = { start: 9000, end: 9999, total: 10_000, type: 'video/mp4', buf: bytes(9000, 9999) }
    expect(slicePart(tail, { start: 9500, end: null })?.headers['content-range']).toBe('bytes 9500-9999/10000')
    expect(slicePart(tail, { start: 9900, end: 20_000 })?.buf.byteLength).toBe(100)
  })

  it('refuses ranges the part does not cover', () => {
    expect(covers(part, { start: 999, end: 1500 })).toBe(false)
    expect(slicePart(part, { start: 2000, end: 3000 })).toBeNull()
    expect(slicePart(part, { start: 1000, end: null })).toBeNull()
    expect(slicePart(part, { start: 10_000, end: 10_001 })).toBeNull()
  })
})
