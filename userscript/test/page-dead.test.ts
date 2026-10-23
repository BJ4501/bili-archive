import { describe, expect, it } from 'vitest'
import type { Dead } from '../src/shared/bridge'
import { watchDead } from '../src/page/dead'

const BVID = 'BV17x411w7KC'
const ERROR = { code: 404, message: '啥都木有' }

function setup(target: Record<string, unknown>, current: string | null = BVID) {
  const reports: Dead[] = []
  watchDead(target, () => current, (dead) => reports.push(dead))
  return reports
}

describe('watchDead', () => {
  it('reports when the inline script assigns an error state and keeps the value readable', () => {
    const win: Record<string, unknown> = {}
    const reports = setup(win)
    expect(reports).toEqual([])
    const state = { bvid: BVID, error: ERROR }
    win.__INITIAL_STATE__ = state
    expect(win.__INITIAL_STATE__).toBe(state)
    expect(reports).toEqual([{ bvid: BVID, ...ERROR }])
  })

  it('ignores a live page', () => {
    const win: Record<string, unknown> = {}
    const reports = setup(win)
    win.__INITIAL_STATE__ = { bvid: BVID, videoData: {}, error: {} }
    expect(reports).toEqual([])
  })

  it('checks the existing value on late injection', () => {
    const win: Record<string, unknown> = { __INITIAL_STATE__: { error: ERROR } }
    expect(setup(win)).toEqual([{ bvid: BVID, ...ERROR }])
    expect(Object.getOwnPropertyDescriptor(win, '__INITIAL_STATE__')?.value).toEqual({ error: ERROR })
  })

  it('falls back to the state bvid and needs one', () => {
    const win: Record<string, unknown> = {}
    const reports = setup(win, null)
    win.__INITIAL_STATE__ = { error: ERROR }
    win.__INITIAL_STATE__ = { bvid: BVID, error: ERROR }
    expect(reports).toEqual([{ bvid: BVID, ...ERROR }])
  })

  it('stays deletable by the page', () => {
    const win: Record<string, unknown> = {}
    setup(win)
    win.__INITIAL_STATE__ = { error: {} }
    delete win.__INITIAL_STATE__
    expect('__INITIAL_STATE__' in win).toBe(false)
  })
})
