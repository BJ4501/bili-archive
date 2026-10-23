import { describe, expect, it, vi } from 'vitest'
import view from '../../server/tests/fixtures/bili/view.json'
import { compatDm, compatReplyMain, compatReplyReply, compatSubtitle, compatView } from '../src/sandbox/compat'

function fakeNas(answers: { json?: unknown; raw?: unknown; binary?: unknown }) {
  return {
    json: vi.fn(async () => (answers.json === undefined ? null : { code: 0, message: '0', data: answers.json })),
    raw: vi.fn(async () => answers.raw ?? null),
    binary: vi.fn(async () => answers.binary ?? null),
  }
}

describe('sandbox compat', () => {
  it('view: checked data, 404 as missing, wrong bvid as invalid', async () => {
    const data = view.data
    const nas = fakeNas({ json: data })
    expect(await compatView(nas as never, { bvid: data.bvid })).toEqual({ state: 'ok', data })
    expect(nas.json).toHaveBeenCalledWith('/compat/view', { bvid: data.bvid })
    expect(await compatView(nas as never, { bvid: 'BV17x411w7KC' })).toEqual({ state: 'invalid', reason: 'view bvid/aid' })
    expect(await compatView(fakeNas({}) as never, { bvid: data.bvid })).toEqual({ state: 'missing' })
  })

  it('reply/main forwards mode and pagination_str only when given', async () => {
    const nas = fakeNas({ json: { cursor: { is_end: true, all_count: 0 }, replies: [] } })
    await compatReplyMain(nas as never, { oid: 1, mode: 3, pagination: '{"offset":"x"}' })
    await compatReplyMain(nas as never, { oid: 1, mode: 2, pagination: null })
    expect(nas.json.mock.calls).toEqual([
      ['/compat/reply/main', { oid: 1, mode: 3, pagination_str: '{"offset":"x"}' }],
      ['/compat/reply/main', { oid: 1, mode: 2 }],
    ])
  })

  it('reply/reply passes paging through', async () => {
    const nas = fakeNas({ json: { page: { count: 0 }, replies: [] } })
    expect((await compatReplyReply(nas as never, { oid: 1, root: 2, pn: 3, ps: 10 })).state).toBe('ok')
    expect(nas.json).toHaveBeenCalledWith('/compat/reply/reply', { oid: 1, root: 2, pn: 3, ps: 10 })
  })

  it('subtitle reads raw BCC from the per-cid path', async () => {
    const nas = fakeNas({ raw: { body: [{ from: 0, to: 1, content: 'x' }] } })
    expect((await compatSubtitle(nas as never, { cid: 5, lang: 'zh-CN' })).state).toBe('ok')
    expect(nas.raw).toHaveBeenCalledWith('/compat/subtitle/5/zh-CN.json')
    expect(await compatSubtitle(fakeNas({ raw: { body: 'x' } }) as never, { cid: 5, lang: 'zh-CN' })).toEqual({
      state: 'invalid',
      reason: 'subtitle body',
    })
  })

  it('dm keeps 200/304 and drops pid when unknown', async () => {
    const buf = new ArrayBuffer(3)
    const nas = fakeNas({ binary: { status: 200, buf } })
    expect(await compatDm(nas as never, { oid: 5, pid: null, segment: 2 })).toEqual({ state: 'ok', status: 200, buf })
    expect(nas.binary).toHaveBeenCalledWith('/compat/dm/seg.so', { oid: 5, segment_index: 2 })
    expect(await compatDm(fakeNas({}) as never, { oid: 5, pid: 1, segment: 1 })).toEqual({ state: 'missing' })
  })
})
