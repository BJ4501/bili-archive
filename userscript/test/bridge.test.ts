import { describe, expect, it } from 'vitest'
import {
  NS,
  clip,
  isEvent,
  isRequest,
  isResponse,
  newChannelId,
  readyEventName,
  type PageDiag,
} from '../src/shared/bridge'

const CHAN = 'a'.repeat(32)
const BVID = 'BV1GJ411x7h7'
const req = (extra: Record<string, unknown> = {}) => ({
  ns: NS,
  chan: CHAN,
  dir: 'req',
  id: 1,
  op: 'lookup',
  args: { bvid: BVID },
  ...extra,
})
const diag = (): PageDiag => ({
  counters: { playurl: { hit: 1, pass: 1, invalid: 0 } },
  observed: { worker: ['https://www.bilibili.com/w.js'], sharedWorker: [], serviceWorker: [], rtc: 0 },
  errors: [{ t: 1.5, where: 'fetch', message: 'boom' }],
})
const evt = (type: string, data: unknown) => ({ ns: NS, chan: CHAN, dir: 'evt', type, data })

describe('isRequest', () => {
  it('accepts a whitelisted op with valid args', () => {
    expect(isRequest(req(), CHAN)).toBe(true)
    expect(isRequest(req({ op: 'track', args: { id: 7, range: 'bytes=0-1048575' } }), CHAN)).toBe(true)
    expect(isRequest(req({ op: 'track', args: { id: 7, range: 'bytes=100-' } }), CHAN)).toBe(true)
    expect(isRequest(req({ op: 'track', args: { id: 7, range: null } }), CHAN)).toBe(true)
    expect(isRequest(req({ op: 'playurl', args: { bvid: BVID, cid: 270001, qn: 80 } }), CHAN)).toBe(true)
    expect(isRequest(req({ op: 'playurl', args: { bvid: BVID, cid: 270001, qn: null } }), CHAN)).toBe(true)
  })

  it.each([
    { bvid: BVID, cid: 0, qn: null },
    { bvid: BVID, cid: '270001', qn: null },
    { bvid: BVID, cid: 270001 },
    { bvid: BVID, cid: 270001, qn: 0 },
    { bvid: 'BV1x', cid: 270001, qn: null },
    { bvid: BVID, cid: 270001, qn: null, mode: 'direct' },
  ])('rejects playurl args %o', (args) => {
    expect(isRequest(req({ op: 'playurl', args }), CHAN)).toBe(false)
  })

  it.each([
    { id: 0, range: null },
    { id: '7', range: null },
    { id: 7 },
    { id: 7, range: 'bytes=-500' },
    { id: 7, range: 'bytes=0-1, 5-9' },
    { id: 7, range: 'bytes=0-1\r\nAuthorization: x' },
    { id: 7, range: null, url: 'https://evil.example/' },
  ])('rejects track args %o', (args) => {
    expect(isRequest(req({ op: 'track', args }), CHAN)).toBe(false)
  })

  it.each([
    ['view', { bvid: BVID }],
    ['dm', { oid: 270001, pid: 170001, segment: 1 }],
    ['dm', { oid: 270001, pid: null, segment: 3 }],
    ['replyMain', { oid: 170001, mode: 3, pagination: '{"offset":""}' }],
    ['replyMain', { oid: 170001, mode: 2, pagination: null }],
    ['replyReply', { oid: 170001, root: 2, pn: 1, ps: 10 }],
    ['subtitle', { cid: 270001, lang: 'zh-CN' }],
    ['subtitle', { cid: 270001, lang: 'ai-zh' }],
  ])('accepts %s args %o', (op, args) => {
    expect(isRequest(req({ op, args }), CHAN)).toBe(true)
  })

  it.each([
    ['view', { bvid: 'BV1x' }],
    ['dm', { oid: 270001, pid: 170001, segment: 0 }],
    ['dm', { oid: 270001, segment: 1 }],
    ['dm', { oid: '270001', pid: null, segment: 1 }],
    ['replyMain', { oid: 170001, mode: 9, pagination: null }],
    ['replyMain', { oid: 170001, mode: 1, pagination: null }],
    ['replyMain', { oid: 170001, mode: 3, pagination: 'x'.repeat(501) }],
    ['replyMain', { oid: 170001, mode: 3, pagination: null, url: 'https://evil.example' }],
    ['replyReply', { oid: 170001, root: 2, pn: 1, ps: 50 }],
    ['replyReply', { oid: 170001, root: 0, pn: 1, ps: 10 }],
    ['subtitle', { cid: 270001, lang: '../token' }],
    ['subtitle', { cid: 270001, lang: 'zh-CN.json?x=1' }],
    ['subtitle', { cid: 270001, lang: '' }],
  ])('rejects %s args %o', (op, args) => {
    expect(isRequest(req({ op, args }), CHAN)).toBe(false)
  })

  it.each([
    ['wrong channel', req({ chan: 'b'.repeat(32) })],
    ['wrong namespace', req({ ns: 'other' })],
    ['wrong direction', req({ dir: 'res' })],
    ['unknown op', req({ op: 'fetch' })],
    ['prototype op', req({ op: 'toString' })],
    ['negative id', req({ id: -1 })],
    ['fractional id', req({ id: 1.5 })],
    ['string id', req({ id: '1' })],
    ['bad bvid', req({ args: { bvid: 'BV1../../x' } })],
    ['extra args', req({ args: { bvid: BVID, url: 'https://evil.example' } })],
    ['missing args', req({ args: undefined })],
    ['array args', req({ args: [BVID] })],
  ])('rejects %s', (_, message) => {
    expect(isRequest(message, CHAN)).toBe(false)
  })

  it.each([null, undefined, 'x', 42, [], new ArrayBuffer(1)])('rejects %s', (value) => {
    expect(isRequest(value, CHAN)).toBe(false)
  })
})

describe('isResponse', () => {
  const res = (extra: Record<string, unknown> = {}) => ({ ns: NS, chan: CHAN, dir: 'res', id: 3, ok: true, ...extra })

  it('accepts data and ArrayBuffer payloads', () => {
    expect(isResponse(res({ data: { a: 1 } }), CHAN)).toBe(true)
    expect(isResponse(res({ buf: new ArrayBuffer(4) }), CHAN)).toBe(true)
    expect(isResponse(res({ ok: false, error: 'x' }), CHAN)).toBe(true)
  })

  it('rejects malformed responses', () => {
    expect(isResponse(res({ buf: new Uint8Array(4) }), CHAN)).toBe(false)
    expect(isResponse(res({ ok: 'yes' }), CHAN)).toBe(false)
    expect(isResponse(res({ chan: 'x' }), CHAN)).toBe(false)
    expect(isResponse(req(), CHAN)).toBe(false)
  })
})

describe('isEvent', () => {
  it('accepts hello, diag, route, play and dead events', () => {
    const hello = { scriptsInDom: 2, readyState: 'loading', late: { playinfo: true, initialState: false } }
    expect(isEvent(evt('hello', hello), CHAN)).toBe(true)
    expect(isEvent(evt('diag', diag()), CHAN)).toBe(true)
    expect(isEvent(evt('route', { bvid: BVID }), CHAN)).toBe(true)
    expect(isEvent(evt('route', { bvid: null }), CHAN)).toBe(true)
    expect(isEvent(evt('play', { bvid: BVID, cid: 1, source: 'nas', reason: 'archived' }), CHAN)).toBe(true)
    expect(isEvent(evt('play', { bvid: BVID, cid: 1, source: 'bili', reason: 'timeout' }), CHAN)).toBe(true)
    expect(isEvent(evt('dead', { bvid: BVID, code: 404, message: '啥都木有' }), CHAN)).toBe(true)
  })

  it.each([
    ['route', { bvid: 'x' }],
    ['route', {}],
    ['play', { bvid: BVID, cid: 1, source: 'cdn', reason: 'archived' }],
    ['play', { bvid: BVID, cid: 1, source: 'nas', reason: 'because' }],
    ['play', { bvid: BVID, cid: 0, source: 'nas', reason: 'archived' }],
    ['play', { bvid: BVID, cid: 1, source: 'nas', reason: 'archived', html: '<b>' }],
    ['dead', { bvid: null, code: 404, message: '' }],
    ['dead', { bvid: BVID, code: '404', message: '' }],
    ['dead', { bvid: BVID, code: 404, message: 'x'.repeat(101) }],
    ['dead', { bvid: BVID, code: 404, message: '', href: 'javascript:alert(1)' }],
    ['toString', {}],
  ])('rejects %s %o', (type, data) => {
    expect(isEvent(evt(type, data), CHAN)).toBe(false)
  })

  it('rejects unknown types and malformed payloads', () => {
    expect(isEvent(evt('token', {}), CHAN)).toBe(false)
    expect(isEvent(evt('hello', { scriptsInDom: -1, readyState: 'x', late: {} }), CHAN)).toBe(false)
    expect(isEvent(evt('diag', { ...diag(), counters: { evil: { hit: 1, pass: 0, invalid: 0 } } }), CHAN)).toBe(false)
    expect(isEvent(evt('diag', { ...diag(), counters: { view: { hit: 'x', pass: 0, invalid: 0 } } }), CHAN)).toBe(false)
    const long = { ...diag(), errors: [{ t: 1, where: 'x', message: 'y'.repeat(301) }] }
    expect(isEvent(evt('diag', long), CHAN)).toBe(false)
    const many = { ...diag(), errors: Array.from({ length: 21 }, () => ({ t: 1, where: 'x', message: 'y' })) }
    expect(isEvent(evt('diag', many), CHAN)).toBe(false)
    expect(isEvent({ ...evt('diag', diag()), chan: 'other' }, CHAN)).toBe(false)
  })
})

describe('helpers', () => {
  it('creates 128-bit hex channel ids', () => {
    const id = newChannelId()
    expect(id).toMatch(/^[0-9a-f]{32}$/)
    expect(newChannelId()).not.toBe(id)
    expect(newChannelId((b) => b.fill(255))).toBe('f'.repeat(32))
  })

  it('names the ready event per channel', () => {
    expect(readyEventName(CHAN)).toBe(`bili-archive:ready:${CHAN}`)
  })

  it('clips long text', () => {
    expect(clip('abc', 5)).toBe('abc')
    expect(clip('abcdef', 5)).toBe('abcd…')
  })
})
