import { describe, expect, it } from 'vitest'
import { WARN_INJECT, WARN_LATE, statusView, type StatusInput } from '../src/sandbox/ui/status'

const base: StatusInput = {
  configured: true,
  takeover: 'auto',
  bvid: 'BV1GJ411x7h7',
  lookup: { state: 'pending' },
  injected: true,
  late: false,
  scriptsInDom: 0,
}
const data = { aid: 1, bvid: 'BV1GJ411x7h7', duration: 4, remote_status: 'normal', archive_status: 'complete', title: 't', desc: '', pages: [] }

describe('statusView', () => {
  it.each([
    [{ configured: false }, 'unconfigured', '未配置'],
    [{ takeover: 'off' as const }, 'off', 'B 站'],
    [{ bvid: null, lookup: null }, 'bili', 'B 站'],
    [{}, 'pending', '查询中'],
    [{ lookup: { state: 'archived' as const, data } }, 'nas', 'NAS'],
    [{ lookup: { state: 'missing' as const } }, 'bili', 'B 站'],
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

  it('warns about late or failed injection and reports scriptsInDom', () => {
    const view = statusView({ ...base, injected: false, late: true, scriptsInDom: 3 })
    expect(view.warnings).toEqual([WARN_INJECT, WARN_LATE])
    expect(view.title).toContain('document.scripts.length = 3')
  })
})
