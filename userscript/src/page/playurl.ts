// F-US-4 / F-US-5: hold the player's playurl request until lookup answers (at most 2 s).
// Archived -> /compat/playurl from the sandbox; otherwise the stashed __playinfo__ (once, for
// the server-rendered video) or the original request.

import type { Play, PlayReason } from '../shared/bridge'
import { aidToBvid } from '../shared/bvid'
import { isBvid } from '../shared/rules'
import type { PlayurlReply } from '../sandbox/compat'
import type { LookupResult } from '../sandbox/lookup'
import type { Answer, Counter, Handler } from './net'

export const LOOKUP_WAIT_MS = 2000
const LOOKUP_TIMEOUT_MS = 15_000

export type LookupOutcome = LookupResult | { state: 'timeout' }

type Ask = (bvid: string, timeoutMs: number) => Promise<LookupResult>

/** Page-side cache of lookup answers; the sandbox caches too, this saves the round trip. */
export class PageLookups {
  private readonly entries = new Map<string, Promise<LookupResult>>()

  constructor(private readonly ask: Ask) {}

  get(bvid: string): Promise<LookupResult> {
    let entry = this.entries.get(bvid)
    if (!entry) {
      entry = this.ask(bvid, LOOKUP_TIMEOUT_MS)
      this.entries.set(bvid, entry)
      void entry.then((result) => {
        if (result.state === 'error') this.entries.delete(bvid)
      })
    }
    return entry
  }

  wait(bvid: string, ms = LOOKUP_WAIT_MS): Promise<LookupOutcome> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ state: 'timeout' }), ms)
      void this.get(bvid).then((result) => {
        clearTimeout(timer)
        resolve(result)
      })
    })
  }
}

export interface PlayurlDeps {
  lookups: Pick<PageLookups, 'wait'>
  playurl(args: { bvid: string; cid: number; qn: number | null }): Promise<PlayurlReply | null>
  initial(): { bvid: string | null; cid: number | null }
  stash: { take(): unknown }
  currentBvid(): string | null
  report(play: Play): void
  counter: Counter
}

const positive = (value: string | null): number | null => {
  const n = value === null ? NaN : Number(value)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

export function requestIds(url: string, current: string | null): { bvid: string | null; cid: number | null; qn: number | null } {
  const q = new URL(url).searchParams
  const fromParam = q.get('bvid')
  const aid = q.get('avid') ?? q.get('aid')
  const bvid = isBvid(fromParam) ? fromParam : (aid && aidToBvid(aid)) || current
  return { bvid, cid: positive(q.get('cid')), qn: positive(q.get('qn')) }
}

const json = (value: unknown): Answer => ({
  status: 200,
  headers: { 'content-type': 'application/json; charset=utf-8' },
  body: JSON.stringify(value),
})

export function playurlHandler(deps: PlayurlDeps): Handler {
  const fallback = (bvid: string, cid: number, reason: PlayReason): Answer | null => {
    deps.report({ bvid, cid, source: 'bili', reason })
    const initial = deps.initial()
    if (initial.bvid !== bvid || (initial.cid !== null && initial.cid !== cid)) return null
    const original = deps.stash.take()
    return original === undefined ? null : json(original)
  }

  const decide = async (bvid: string, cid: number, qn: number | null): Promise<Answer | null> => {
    const lookup = await deps.lookups.wait(bvid)
    if (lookup.state === 'timeout' || lookup.state === 'error') return fallback(bvid, cid, lookup.state)
    if (lookup.state === 'missing') return fallback(bvid, cid, 'missing')
    const page = lookup.data.pages.find((p) => p.cid === cid)
    if (!page?.has_media) return fallback(bvid, cid, 'nomedia')
    const reply = await deps.playurl({ bvid, cid, qn })
    if (!reply) return fallback(bvid, cid, 'error')
    if (reply.state === 'missing') return fallback(bvid, cid, 'nomedia')
    if (reply.state === 'invalid') {
      deps.counter.count('playurl', 'invalid')
      return fallback(bvid, cid, 'invalid')
    }
    deps.report({ bvid, cid, source: 'nas', reason: 'archived' })
    return json({ code: 0, message: '0', ttl: 1, data: reply.data })
  }

  return (request) => {
    const { bvid, cid, qn } = requestIds(request.url, deps.currentBvid())
    if (!bvid || !cid) {
      deps.counter.count('playurl', 'invalid')
      return null
    }
    return decide(bvid, cid, qn)
  }
}
