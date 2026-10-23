// F-US-11: a dead video page records its bvid in GM storage, so the landing page a client-side
// jump leads to can still name the video. Without a fresh mark the landing URL and referrer are used.

import { RULES, bvidFromLandingUrl, bvidFromReferrer, isBvid } from '../shared/rules'

export const DEAD_KEY = 'deadMark'

export interface KeyStore {
  get(key: string): unknown
  set(key: string, value: unknown): void
}

export type DeadSource = 'state' | 'url' | 'mark' | 'referrer'

export interface Found {
  bvid: string
  source: DeadSource
}

export function markDead(store: KeyStore, bvid: string, now: number): void {
  store.set(DEAD_KEY, { bvid, t: now })
}

function takeMark(store: KeyStore, now: number): string | null {
  const mark = store.get(DEAD_KEY) as { bvid?: unknown; t?: unknown } | null
  if (!mark) return null
  store.set(DEAD_KEY, null)
  const age = typeof mark.t === 'number' ? now - mark.t : NaN
  return isBvid(mark.bvid) && age >= 0 && age <= RULES.dead.markTtlMs ? mark.bvid : null
}

/** URL parameters first, then a fresh mark (consumed), then the referrer. */
export function landingBvid(store: KeyStore, href: string, referrer: string, now: number): Found | null {
  const fromUrl = bvidFromLandingUrl(href)
  const fromMark = takeMark(store, now)
  if (fromUrl) return { bvid: fromUrl, source: 'url' }
  if (fromMark) return { bvid: fromMark, source: 'mark' }
  const fromReferrer = bvidFromReferrer(referrer)
  return fromReferrer ? { bvid: fromReferrer, source: 'referrer' } : null
}
