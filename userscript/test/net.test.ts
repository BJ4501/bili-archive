import { afterEach, describe, expect, it, vi } from 'vitest'
import { hookFetch, type Answer, type Counter, type Handlers } from '../src/page/net'

const original = globalThis.fetch
const counter: Counter = { count: () => undefined, error: () => undefined }

afterEach(() => {
  globalThis.fetch = original
})

describe('hookFetch', () => {
  it('delivers synthetic answers, including a body-less 304', async () => {
    const passed = vi.fn(async () => new Response('net'))
    globalThis.fetch = passed as typeof fetch
    const handlers: Handlers = {
      dmSeg: async (request): Promise<Answer> =>
        request.url.includes('segment_index=2')
          ? { status: 304, headers: {}, body: new ArrayBuffer(0) }
          : { status: 200, headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array([1, 2]).buffer },
    }
    hookFetch(counter, handlers)
    const seg = 'https://api.bilibili.com/x/v2/dm/wbi/web/seg.so?oid=1&segment_index='
    const first = await fetch(`${seg}1`)
    expect(first.status).toBe(200)
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(new Uint8Array([1, 2]))
    const past = await fetch(`${seg}2`)
    expect(past.status).toBe(304)
    expect(past.url).toBe(`${seg}2`)
    expect((await past.arrayBuffer()).byteLength).toBe(0)
    expect(passed).not.toHaveBeenCalled()
  })

  it('sends write methods to the network untouched', async () => {
    const passed = vi.fn(async () => new Response('{}'))
    globalThis.fetch = passed as typeof fetch
    const dm = vi.fn(async () => null)
    hookFetch(counter, { dmSeg: dm })
    await fetch('https://api.bilibili.com/x/v2/dm/wbi/web/seg.so?oid=1', { method: 'POST' })
    expect(dm).not.toHaveBeenCalled()
    expect(passed).toHaveBeenCalledTimes(1)
  })
})
