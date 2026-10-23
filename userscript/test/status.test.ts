import { describe, expect, it } from 'vitest'
import { WARN_BYPASS, WARN_INJECT, WARN_INVALID, WARN_LATE, statusView, type StatusInput } from '../src/sandbox/ui/status'

const base: StatusInput = {
  configured: true,
  takeover: 'auto',
  bvid: 'BV1GJ411x7h7',
  bypass: false,
  lookup: { state: 'pending' },
  play: null,
  invalid: false,
  injected: true,
  late: false,
  scriptsInDom: 0,
}
const data = { aid: 1, bvid: 'BV1GJ411x7h7', duration: 4, remote_status: 'normal', archive_status: 'complete', title: 't', desc: '', pages: [] }

describe('statusView', () => {
  it('explains a page switched to the bilibili source', () => {
    expect(statusView({ ...base, bypass: true, lookup: null }).title).toContain(WARN_BYPASS)
  })


  it.each([
    [{ configured: false }, 'unconfigured', '未配置'],
    [{ takeover: 'off' as const }, 'off', 'B 站'],
    [{ bvid: null, lookup: null }, 'bili', 'B 站'],
    [{}, 'pending', '查询中'],
    [{ lookup: { state: 'archived' as const, data } }, 'nas', 'NAS'],
    [{ lookup: { state: 'missing' as const } }, 'bili', 'B 站'],
    [{ bypass: true, lookup: null }, 'bili', 'B 站'],
    [{ lookup: { state: 'error' as const, message: 'Token 无效或已撤销' } }, 'error', 'B 站'],
  ])('%o -> %s', (extra, source, label) => {
    const view = statusView({ ...base, ...extra })
    expect(view.source).toBe(source)
    expect(view.label).toBe(label)
    expect(view.warnings).toEqual([])
  })

  it('explains errors and missing videos in the title', () => {
    expect(statusView({ ...base, lookup: { state: 'missing' } }).title).toContain('NAS 未收录')
    expect(statusView({ ...base, lookup: { state: 'error', message: 'Token 无效' } }).title).toContain('Token 无效')
  })

  it('reports a playurl that fell back to bilibili for the current video only', () => {
    const archived = { ...base, lookup: { state: 'archived' as const, data } }
    const play = (reason: 'timeout' | 'invalid' | 'error' | 'nomedia' | 'archived', source: 'nas' | 'bili' = 'bili') => ({
      bvid: base.bvid!,
      cid: 1,
      source,
      reason,
    })
    expect(statusView({ ...archived, play: play('timeout') })).toMatchObject({ source: 'bili', label: 'B 站' })
    expect(statusView({ ...archived, play: play('timeout') }).title).toContain('NAS 查询超时')
    expect(statusView({ ...archived, play: play('error') }).source).toBe('error')
    expect(statusView({ ...archived, play: play('nomedia') }).title).toContain('没有本地媒体')
    expect(statusView({ ...archived, play: play('archived', 'nas') }).source).toBe('nas')
    expect(statusView({ ...archived, play: { ...play('timeout'), bvid: 'BV17x411w7KC' } }).source).toBe('nas')
  })

  it('warns about late or failed injection, invalid responses and reports scriptsInDom', () => {
    const view = statusView({ ...base, injected: false, late: true, invalid: true, scriptsInDom: 3 })
    expect(view.warnings).toEqual([WARN_INJECT, WARN_LATE, WARN_INVALID])
    expect(view.title).toContain('document.scripts.length = 3')
  })
})
