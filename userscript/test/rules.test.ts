import { describe, expect, it } from 'vitest'
import {
  RULES,
  RULE_NAMES,
  bvidFromLandingUrl,
  bvidFromReferrer,
  bvidFromLocation,
  classifyUrl,
  isBvid,
  isLandingPage,
  readDeadState,
  readInitialState,
} from '../src/shared/rules'

const API = 'https://api.bilibili.com'

describe('classifyUrl', () => {
  it.each([
    [`${API}/x/player/wbi/playurl?bvid=BV1xx&cid=1`, 'playurl'],
    [`${API}/x/player/playurl?cid=1`, 'playurl'],
    [`${API}/x/web-interface/view?bvid=BV1`, 'view'],
    [`${API}/x/web-interface/wbi/view?bvid=BV1`, 'view'],
    [`${API}/x/web-interface/wbi/view`, 'view'],
    [`${API}/x/player/wbi/v2?aid=1&cid=2`, 'playerV2'],
    [`${API}/x/v2/dm/wbi/web/seg.so?oid=1&segment_index=1`, 'dmSeg'],
    [`${API}/x/v2/dm/web/seg.so?oid=1`, 'dmSeg'],
    [`${API}/x/v2/reply/wbi/main?oid=1&mode=3`, 'replyMain'],
    [`${API}/x/v2/reply/reply?oid=1&root=2`, 'replyReply'],
    ['https://bili-archive.invalid/track/42', 'track'],
    ['https://bili-archive.invalid/track/42?x=1', 'track'],
    ['https://bili-archive.invalid/subtitle/270001/zh-CN.json', 'subtitle'],
  ])('%s -> %s', (url, rule) => {
    expect(classifyUrl(url)).toBe(rule)
  })

  it.each([
    `${API}/x/web-interface/view/detail?bvid=BV1`,
    `${API}/x/web-interface/view/detail/tag?aid=1`,
    `${API}/x/web-interface/wbi/view/detail?bvid=BV1`,
    `${API}/x/player/wbi/playurlx`,
    `${API}/x/player/wbi/v2/extra`,
    `${API}/x/v2/dm/post`,
    `${API}/x/v2/reply/add`,
    `${API}/x/v2/reply/action`,
    `${API}/x/v2/reply/main?oid=1`,
    `https://evil.example/x/player/wbi/playurl?cid=1`,
    `https://api.bilibili.com.evil.example/x/player/wbi/playurl`,
    'https://bili-archive.invalid/track/abc',
    'https://bili-archive.invalid/subtitle/1/../x.json',
    'https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/1.m4s',
  ])('passes %s through', (url) => {
    expect(classifyUrl(url)).toBeNull()
  })

  it('names every rule', () => {
    expect([...RULE_NAMES].sort()).toEqual(
      ['dmSeg', 'playerV2', 'playurl', 'replyMain', 'replyReply', 'subtitle', 'track', 'view'].sort(),
    )
  })
})

describe('bvidFromLocation', () => {
  it.each([
    ['https://www.bilibili.com/video/BV1GJ411x7h7/', 'BV1GJ411x7h7'],
    ['https://www.bilibili.com/video/BV1GJ411x7h7?p=2', 'BV1GJ411x7h7'],
    ['https://www.bilibili.com/video/BV1GJ411x7h7', 'BV1GJ411x7h7'],
    ['https://www.bilibili.com/list/ml123?bvid=BV1GJ411x7h7&oid=1', 'BV1GJ411x7h7'],
    ['https://www.bilibili.com/list/watchlater?bvid=BV1GJ411x7h7', 'BV1GJ411x7h7'],
    ['https://www.bilibili.com/video/av170001/', 'BV17x411w7KC'],
    ['https://www.bilibili.com/video/AV170001?p=2', 'BV17x411w7KC'],
  ])('%s', (href, bvid) => {
    expect(bvidFromLocation(href)).toBe(bvid)
  })

  it.each([
    'https://www.bilibili.com/video/BV1GJ411x7h7x/',
    'https://www.bilibili.com/video/BV0GJ411x7h7/',
    'https://www.bilibili.com/list/ml123',
    'https://www.bilibili.com/video/av0/',
    'https://www.bilibili.com/video/av12x/',
    'https://www.bilibili.com/list/ml123?bvid=nope',
    'https://www.bilibili.com/',
  ])('none for %s', (href) => {
    expect(bvidFromLocation(href)).toBeNull()
  })
})

describe('RULES', () => {
  it('has a version and the F-US-1 match patterns', () => {
    expect(RULES.version).toMatch(/^\d{4}\.\d{2}\.\d{2}-\d+$/)
    expect(RULES.matches).toEqual([
      'https://www.bilibili.com/video/*',
      'https://www.bilibili.com/list/*',
      'https://www.bilibili.com/404*',
    ])
  })

  it('validates bvids', () => {
    expect(isBvid('BV1GJ411x7h7')).toBe(true)
    expect(isBvid('BV1GJ411x7hI')).toBe(false)
    expect(isBvid(42)).toBe(false)
  })
})

describe('readInitialState', () => {
  it('reads bvid and cid from the server-rendered state', () => {
    const state = { aid: 170001, bvid: 'BV17x411w7KC', p: 1, videoData: { bvid: 'BV17x411w7KC', cid: 270001 } }
    expect(readInitialState(state)).toEqual({ bvid: 'BV17x411w7KC', cid: 270001 })
    expect(readInitialState({ videoData: { bvid: 'BV17x411w7KC' }, cid: 5 })).toEqual({ bvid: 'BV17x411w7KC', cid: 5 })
  })

  it.each([undefined, null, 'x', { bvid: 'nope', videoData: null }, { error: { code: 404 } }])('nothing from %o', (state) => {
    expect(readInitialState(state)).toEqual({ bvid: null, cid: null })
  })
})

describe('dead video pages (F-US-11)', () => {
  const BV = 'BV1GJ411x7h7'

  it('reads a non-zero error from __INITIAL_STATE__', () => {
    expect(readDeadState({ error: { code: 404, message: '啥都木有' } })).toEqual({ code: 404, message: '啥都木有' })
    expect(readDeadState({ error: { code: -404 } })).toEqual({ code: -404, message: '' })
  })

  it.each([[{ error: {} }], [{ error: { code: 0 } }], [{ error: { code: '404' } }], [{}], [null], [undefined]])(
    'treats %j as alive',
    (state) => {
      expect(readDeadState(state)).toBeNull()
    },
  )

  it('recognizes the landing page on www.bilibili.com only', () => {
    expect(isLandingPage('https://www.bilibili.com/404')).toBe(true)
    expect(isLandingPage('https://www.bilibili.com/404.html?x=1')).toBe(true)
    expect(isLandingPage(`https://www.bilibili.com/video/${BV}/`)).toBe(false)
    expect(isLandingPage('https://www.bilibili.com/4040')).toBe(false)
    expect(isLandingPage('https://evil.example/404')).toBe(false)
  })

  it('takes the bvid from landing URL parameters', () => {
    expect(bvidFromLandingUrl(`https://www.bilibili.com/404?bvid=${BV}`)).toBe(BV)
    const from = encodeURIComponent(`https://www.bilibili.com/video/${BV}/?p=2`)
    expect(bvidFromLandingUrl(`https://www.bilibili.com/404?from_url=${from}`)).toBe(BV)
    expect(bvidFromLandingUrl('https://www.bilibili.com/404?bvid=BV1xx')).toBeNull()
    expect(bvidFromLandingUrl('https://www.bilibili.com/404')).toBeNull()
  })

  it('takes the bvid from a bilibili video page referrer', () => {
    expect(bvidFromReferrer(`https://www.bilibili.com/video/${BV}/`)).toBe(BV)
    expect(bvidFromReferrer('https://www.bilibili.com/video/av170001/')).toBe('BV17x411w7KC')
    expect(bvidFromReferrer(`https://evil.example/video/${BV}/`)).toBeNull()
    expect(bvidFromReferrer('https://www.bilibili.com/')).toBeNull()
    expect(bvidFromReferrer('')).toBeNull()
  })
})
