import { describe, expect, it } from 'vitest'
import type { CommentHit, DanmakuHit } from '../api/types'
import { commentLink, danmakuLink, highlightSegments, parseSearchQuery, toSearchQuery } from './search'

const dm = (progress_ms: number): DanmakuHit => ({
  dmid: '1',
  cid: '20',
  aid: '2',
  bvid: 'BV1xx411c7mD',
  page_no: 2,
  progress_ms,
  content: '',
  highlights: [],
  ctime: null,
  title: '',
})

describe('highlightSegments', () => {
  it('splits on code point offsets', () => {
    expect(highlightSegments('🌈彩虹桥🌈彩虹', [[1, 3], [5, 7]])).toEqual([
      { text: '🌈', hit: false },
      { text: '彩虹', hit: true },
      { text: '桥🌈', hit: false },
      { text: '彩虹', hit: true },
    ])
  })

  it('returns the whole text without highlights', () => {
    expect(highlightSegments('abc', [])).toEqual([{ text: 'abc', hit: false }])
    expect(highlightSegments('', [])).toEqual([])
  })

  it('clips overlapping and out-of-range spans and skips empty ones', () => {
    expect(highlightSegments('abcdef', [[4, 9], [0, 2], [1, 3], [3, 3]])).toEqual([
      { text: 'ab', hit: true },
      { text: 'c', hit: true },
      { text: 'd', hit: false },
      { text: 'ef', hit: true },
    ])
  })
})

describe('search query', () => {
  it('parses and normalizes', () => {
    expect(parseSearchQuery({ q: ' 彩虹 ', type: 'comment', page: '3' })).toEqual({ q: '彩虹', type: 'comment', page: 3 })
    expect(parseSearchQuery({ type: 'all', page: '0' })).toEqual({ q: '', type: 'danmaku', page: 1 })
    expect(toSearchQuery({ q: '彩虹', type: 'danmaku', page: 1 })).toEqual({ q: '彩虹', type: 'danmaku' })
    expect(toSearchQuery({ q: '', type: 'comment', page: 2 })).toEqual({ type: 'comment', page: '2' })
  })
})

describe('result links', () => {
  it('jumps to the danmaku time in whole seconds', () => {
    expect(danmakuLink(dm(42_900))).toEqual({
      name: 'watch',
      params: { bvid: 'BV1xx411c7mD' },
      query: { cid: '20', t: '42' },
    })
  })

  it('opens the comment section', () => {
    expect(commentLink({ bvid: 'BV1xx411c7mD' } as CommentHit)).toEqual({
      name: 'watch',
      params: { bvid: 'BV1xx411c7mD' },
      hash: '#comments-title',
    })
  })
})
