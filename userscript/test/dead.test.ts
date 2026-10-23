import { describe, expect, it } from 'vitest'
import { DEAD_KEY, landingBvid, markDead, type KeyStore } from '../src/sandbox/dead'

const BV = 'BV17x411w7KC'
const OTHER = 'BV1GJ411x7h7'
const LANDING = 'https://www.bilibili.com/404'

function memory(): KeyStore & { values: Map<string, unknown> } {
  const values = new Map<string, unknown>()
  return { values, get: (k) => values.get(k) ?? null, set: (k, v) => void values.set(k, v) }
}

describe('landingBvid', () => {
  it('uses a fresh mark left by the dead video page and consumes it', () => {
    const store = memory()
    markDead(store, BV, 1_000)
    expect(landingBvid(store, LANDING, '', 1_500)).toEqual({ bvid: BV, source: 'mark' })
    expect(store.values.get(DEAD_KEY)).toBeNull()
    expect(landingBvid(store, LANDING, '', 1_600)).toBeNull()
  })

  it('ignores stale or malformed marks', () => {
    const store = memory()
    markDead(store, BV, 1_000)
    expect(landingBvid(store, LANDING, '', 1_000 + 60_001)).toBeNull()
    store.set(DEAD_KEY, { bvid: 'javascript:', t: 1_000 })
    expect(landingBvid(store, LANDING, '', 1_000)).toBeNull()
    store.set(DEAD_KEY, { bvid: BV, t: 2_000 })
    expect(landingBvid(store, LANDING, '', 1_000)).toBeNull()
  })

  it('prefers URL parameters, then the mark, then the referrer', () => {
    const store = memory()
    markDead(store, OTHER, 1_000)
    expect(landingBvid(store, `${LANDING}?bvid=${BV}`, '', 1_000)).toEqual({ bvid: BV, source: 'url' })
    expect(store.values.get(DEAD_KEY)).toBeNull()
    markDead(store, OTHER, 1_000)
    const referrer = `https://www.bilibili.com/video/${BV}/`
    expect(landingBvid(store, LANDING, referrer, 1_000)).toEqual({ bvid: OTHER, source: 'mark' })
    expect(landingBvid(store, LANDING, referrer, 1_000)).toEqual({ bvid: BV, source: 'referrer' })
  })
})
