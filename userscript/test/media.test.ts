import { describe, expect, it } from 'vitest'
import { MB, parseRange } from '../src/shared/range'
import { MediaProxy, PartCache } from '../src/sandbox/media'
import type { MediaResult } from '../src/sandbox/nas'

const SIZE = 5 * MB + 123

function file(size = SIZE): Uint8Array<ArrayBuffer> {
  const u8 = new Uint8Array(size)
  for (let i = 0; i < size; i++) u8[i] = (i * 7) % 256
  return u8
}

class FakeNas {
  readonly calls: (string | null)[] = []
  constructor(
    private readonly data = file(),
    private readonly ignoreRange = false,
  ) {}

  fetch = async (_id: number, range: string | null): Promise<MediaResult> => {
    this.calls.push(range)
    await Promise.resolve()
    const parsed = range && !this.ignoreRange ? parseRange(range) : null
    const total = this.data.byteLength
    if (!parsed) return { status: 200, headers: { 'content-type': 'video/mp4' }, buf: this.data.slice().buffer }
    if (parsed.start >= total) return { status: 416, headers: { 'content-range': `bytes */${total}` }, buf: new ArrayBuffer(0) }
    const end = Math.min(parsed.end ?? total - 1, total - 1)
    return {
      status: 206,
      headers: { 'content-range': `bytes ${parsed.start}-${end}/${total}`, 'content-type': 'video/mp4' },
      buf: this.data.slice(parsed.start, end + 1).buffer,
    }
  }
}

const expectBytes = (buf: ArrayBuffer, start: number) => {
  const all = file()
  expect(new Uint8Array(buf)).toEqual(all.subarray(start, start + buf.byteLength))
}

describe('MediaProxy', () => {
  it('widens a small range to one chunk and serves the next ranges from the cache', async () => {
    const nas = new FakeNas()
    const proxy = new MediaProxy(nas.fetch, 2 * MB)
    const init = await proxy.get(7, 'bytes=0-797')
    expect(init.status).toBe(206)
    expect(init.headers).toEqual({
      'content-range': `bytes 0-797/${SIZE}`,
      'content-length': '798',
      'content-type': 'video/mp4',
      'accept-ranges': 'bytes',
    })
    expectBytes(init.buf, 0)
    const index = await proxy.get(7, 'bytes=798-1500')
    expectBytes(index.buf, 798)
    expect(index.headers['content-range']).toBe(`bytes 798-1500/${SIZE}`)
    expect(nas.calls).toEqual([`bytes=0-${2 * MB - 1}`])
  })

  it('fetches a range of at least one chunk in one request without splitting', async () => {
    const nas = new FakeNas()
    const proxy = new MediaProxy(nas.fetch, 2 * MB)
    const reply = await proxy.get(7, `bytes=100-${100 + 3 * MB}`)
    expect(reply.buf.byteLength).toBe(3 * MB + 1)
    expect(reply.headers['content-range']).toBe(`bytes 100-${100 + 3 * MB}/${SIZE}`)
    expect(nas.calls).toEqual([`bytes=100-${100 + 3 * MB}`])
  })

  it('takes the total from the NAS and clips at the end of the file', async () => {
    const nas = new FakeNas()
    const proxy = new MediaProxy(nas.fetch, 2 * MB)
    const first = await proxy.get(7, `bytes=${SIZE - 2000}-${SIZE - 1001}`)
    expect(first.headers['content-range']).toBe(`bytes ${SIZE - 2000}-${SIZE - 1001}/${SIZE}`)
    const reply = await proxy.get(7, `bytes=${SIZE - 10}-${SIZE + 1000}`)
    expect(reply.headers['content-range']).toBe(`bytes ${SIZE - 10}-${SIZE - 1}/${SIZE}`)
    expect(reply.buf.byteLength).toBe(10)
    const open = await proxy.get(7, `bytes=${SIZE - 5}-`)
    expect(open.headers['content-range']).toBe(`bytes ${SIZE - 5}-${SIZE - 1}/${SIZE}`)
    expect(nas.calls).toHaveLength(1)
  })

  it('shares an in-flight chunk with overlapping requests', async () => {
    const nas = new FakeNas()
    const proxy = new MediaProxy(nas.fetch, 2 * MB)
    const [a, b] = await Promise.all([proxy.get(7, 'bytes=0-99'), proxy.get(7, 'bytes=100-199')])
    expectBytes(a.buf, 0)
    expectBytes(b.buf, 100)
    expect(nas.calls).toHaveLength(1)
  })

  it('keeps tracks apart', async () => {
    const nas = new FakeNas()
    const proxy = new MediaProxy(nas.fetch, MB)
    await proxy.get(1, 'bytes=0-99')
    await proxy.get(2, 'bytes=0-99')
    expect(nas.calls).toHaveLength(2)
  })

  it('passes requests without or with unsupported ranges and non-206 answers through', async () => {
    const nas = new FakeNas()
    const proxy = new MediaProxy(nas.fetch, MB)
    expect((await proxy.get(7, null)).status).toBe(200)
    expect((await proxy.get(7, 'bytes=-500')).status).toBe(200)
    expect(await proxy.get(7, `bytes=${SIZE}-${SIZE + 9}`)).toMatchObject({ status: 416 })
    expect(nas.calls).toEqual([null, 'bytes=-500', `bytes=${SIZE}-${SIZE + MB - 1}`])
  })

  it('serves ranges from a full 200 answer when the NAS ignores Range', async () => {
    const nas = new FakeNas(file(), true)
    const proxy = new MediaProxy(nas.fetch, MB)
    const reply = await proxy.get(7, 'bytes=10-19')
    expect(reply.status).toBe(206)
    expect(reply.headers['content-range']).toBe(`bytes 10-19/${SIZE}`)
    expectBytes(reply.buf, 10)
  })
})

describe('PartCache', () => {
  const part = (start: number, size: number) => ({
    start,
    end: start + size - 1,
    total: 100 * MB,
    type: 'video/mp4',
    buf: new ArrayBuffer(size),
  })

  it('evicts the least recently used parts above the limit', () => {
    const cache = new PartCache(3 * MB)
    cache.put(1, part(0, MB))
    cache.put(1, part(MB, MB))
    cache.put(1, part(2 * MB, MB))
    expect(cache.find(1, { start: 0, end: 9 })).not.toBeNull()
    cache.put(1, part(3 * MB, MB))
    expect(cache.bytes).toBe(3 * MB)
    expect(cache.find(1, { start: MB, end: MB + 9 })).toBeNull()
    expect(cache.find(1, { start: 0, end: 9 })).not.toBeNull()
    expect(cache.find(1, { start: 3 * MB, end: 3 * MB + 9 })).not.toBeNull()
  })

  it('does not cache parts larger than the limit', () => {
    const cache = new PartCache(MB)
    cache.put(1, part(0, 2 * MB))
    expect(cache.bytes).toBe(0)
  })
})
