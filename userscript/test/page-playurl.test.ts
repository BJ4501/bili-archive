import { describe, expect, it, vi } from 'vitest'
import type { Play } from '../src/shared/bridge'
import type { Answer, NetRequest } from '../src/page/net'
import { PageLookups, playurlHandler, requestIds, type PlayurlDeps } from '../src/page/playurl'
import type { PlayurlReply } from '../src/sandbox/compat'
import type { LookupResult } from '../src/sandbox/lookup'

const BVID = 'BV17x411w7KC'
const OTHER = 'BV1xx411c7mQ'
const API = 'https://api.bilibili.com/x/player/wbi/playurl'
const archived = (cid = 270001, hasMedia = true): LookupResult => ({
  state: 'archived',
  data: {
    aid: 170001,
    bvid: BVID,
    duration: 4,
    remote_status: 'normal',
    archive_status: 'complete',
    title: 't',
    desc: '',
    pages: [{ cid, page_no: 1, part_title: 'P1', removed: false, has_media: hasMedia, qualities: [32], subtitles: [] }],
  },
})
const request = (query: string): NetRequest => ({ rule: 'playurl', url: `${API}?${query}`, method: 'GET', range: null })

function setup(lookup: LookupResult | 'timeout', reply: PlayurlReply | null = { state: 'ok', data: { dash: {} } }) {
  const plays: Play[] = []
  const counts: string[] = []
  const stashValue = { code: 0, data: { from: 'stash' } }
  let stashed: unknown = stashValue
  const playurl = vi.fn(async () => reply)
  const deps: PlayurlDeps = {
    lookups: { wait: async () => (lookup === 'timeout' ? { state: 'timeout' } : lookup) },
    playurl,
    initial: () => ({ bvid: BVID, cid: 270001 }),
    stash: {
      take: () => {
        const value = stashed
        stashed = undefined
        return value
      },
    },
    currentBvid: () => BVID,
    report: (play) => plays.push(play),
    counter: { count: (rule, field) => counts.push(`${rule}.${field}`), error: () => undefined },
  }
  return { handler: playurlHandler(deps), plays, counts, playurl, stashValue }
}

const body = (answer: Answer | null): unknown => (answer ? JSON.parse(String(answer.body)) : null)

describe('requestIds', () => {
  it('takes bvid, then avid, then the page bvid; cid and qn from the query', () => {
    expect(requestIds(`${API}?bvid=${OTHER}&cid=5&qn=80`, BVID)).toEqual({ bvid: OTHER, cid: 5, qn: 80 })
    expect(requestIds(`${API}?avid=170001&cid=5&qn=0`, null)).toEqual({ bvid: BVID, cid: 5, qn: null })
    expect(requestIds(`${API}?cid=x`, BVID)).toEqual({ bvid: BVID, cid: null, qn: null })
  })
})

describe('playurlHandler', () => {
  it('answers an archived page with /compat/playurl in a bilibili envelope', async () => {
    const t = setup(archived())
    const answer = await t.handler(request(`bvid=${BVID}&cid=270001&qn=80`))
    expect(body(answer)).toEqual({ code: 0, message: '0', ttl: 1, data: { dash: {} } })
    expect(t.playurl).toHaveBeenCalledWith({ bvid: BVID, cid: 270001, qn: 80 })
    expect(t.plays).toEqual([{ bvid: BVID, cid: 270001, source: 'nas', reason: 'archived' }])
  })

  it('answers a missing video with the stashed __playinfo__ once, then passes through', async () => {
    const t = setup({ state: 'missing' })
    expect(body(await t.handler(request(`bvid=${BVID}&cid=270001`)))).toEqual(t.stashValue)
    expect(await t.handler(request(`bvid=${BVID}&cid=270001`))).toBeNull()
    expect(t.plays.map((p) => p.reason)).toEqual(['missing', 'missing'])
    expect(t.playurl).not.toHaveBeenCalled()
  })

  it('does not use the stash for another video or page', async () => {
    const t = setup({ state: 'missing' })
    expect(await t.handler(request(`bvid=${OTHER}&cid=270001`))).toBeNull()
    expect(await t.handler(request(`bvid=${BVID}&cid=270002`))).toBeNull()
    expect(body(await t.handler(request(`bvid=${BVID}&cid=270001`)))).toEqual(t.stashValue)
  })

  it('falls back after a lookup timeout', async () => {
    const t = setup('timeout')
    expect(body(await t.handler(request(`bvid=${BVID}&cid=270001`)))).toEqual(t.stashValue)
    expect(t.plays).toEqual([{ bvid: BVID, cid: 270001, source: 'bili', reason: 'timeout' }])
  })

  it('falls back for pages without local media and for invalid or failed NAS answers', async () => {
    const noMedia = setup(archived(270001, false))
    await noMedia.handler(request(`bvid=${BVID}&cid=270001`))
    expect(noMedia.plays[0]?.reason).toBe('nomedia')
    expect(noMedia.playurl).not.toHaveBeenCalled()
    const invalid = setup(archived(), { state: 'invalid', reason: 'dash.video empty' })
    expect(body(await invalid.handler(request(`bvid=${BVID}&cid=270001`)))).toEqual(invalid.stashValue)
    expect(invalid.counts).toEqual(['playurl.invalid'])
    expect(invalid.plays[0]?.reason).toBe('invalid')
    const failed = setup(archived(), null)
    await failed.handler(request(`bvid=${BVID}&cid=270001`))
    expect(failed.plays[0]?.reason).toBe('error')
  })

  it('passes requests without a cid through untouched', () => {
    const t = setup(archived())
    expect(t.handler(request(`bvid=${BVID}`))).toBeNull()
    expect(t.counts).toEqual(['playurl.invalid'])
  })
})

describe('PageLookups', () => {
  it('caches per bvid, retries errors and times out the wait', async () => {
    vi.useFakeTimers()
    try {
      let n = 0
      const lookups = new PageLookups(() => {
        n += 1
        return n === 1 ? Promise.resolve({ state: 'error', message: 'x' }) : new Promise<LookupResult>(() => undefined)
      })
      expect(await lookups.wait(BVID)).toEqual({ state: 'error', message: 'x' })
      const waiting = lookups.wait(BVID)
      await vi.advanceTimersByTimeAsync(2000)
      expect(await waiting).toEqual({ state: 'timeout' })
      lookups.get(BVID)
      expect(n).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
