import { describe, expect, it, vi } from 'vitest'
import type { Op, OpArgs, ResponseMessage } from '../src/shared/bridge'
import { archiveHandlers, type ArchiveDeps } from '../src/page/archive'
import type { Answer, NetRequest } from '../src/page/net'
import type { LookupResult } from '../src/sandbox/lookup'
import { classifyUrl } from '../src/shared/rules'

const BVID = 'BV17x411w7KC'
const AID = 170001
const CID = 270001
const API = 'https://api.bilibili.com'
const LOOKUP: LookupResult = {
  state: 'archived',
  data: {
    aid: AID,
    bvid: BVID,
    duration: 4,
    remote_status: 'normal',
    archive_status: 'complete',
    title: 't',
    desc: '',
    pages: [{ cid: CID, page_no: 1, part_title: 'P1', removed: false, has_media: true, qualities: [32], subtitles: [{ lan: 'zh-CN', lan_doc: '中文' }] }],
  },
}

type Reply = Partial<ResponseMessage>

function setup(lookup: LookupResult | { state: 'timeout' } = LOOKUP, reply: Reply = { ok: true, data: { state: 'ok', data: { from: 'nas' } } }) {
  const calls: [Op, unknown][] = []
  const counts: string[] = []
  const original = vi.fn(async () => ({ code: 0, data: { aid: AID, cid: CID, login_mid: 7, subtitle: { subtitles: [{ lan: 'bili' }] } } }))
  const deps: ArchiveDeps = {
    lookups: { wait: async (bvid) => (bvid === BVID ? lookup : { state: 'missing' }) },
    currentBvid: () => BVID,
    request: async <O extends Op>(op: O, args: OpArgs[O]) => {
      calls.push([op, args])
      return { ns: 'bili-archive', chan: 'c', dir: 'res', id: 1, ok: false, ...reply } as ResponseMessage
    },
    original,
    counter: { count: (rule, field) => counts.push(`${rule}.${field}`), error: () => undefined },
  }
  const handlers = archiveHandlers(deps)
  const run = (url: string): Promise<Answer | null> | null => {
    const rule = classifyUrl(url)
    if (!rule) throw new Error(`no rule for ${url}`)
    const request: NetRequest = { rule, url, method: 'GET', range: null }
    return handlers[rule]!(request)
  }
  return { run, calls, counts, original }
}

const body = (answer: Answer | null): any => (answer ? JSON.parse(String(answer.body)) : null)

describe('view', () => {
  it('answers an archived bvid or aid from /compat/view', async () => {
    const { run, calls } = setup()
    expect(body(await run(`${API}/x/web-interface/wbi/view?bvid=${BVID}`))).toEqual({ code: 0, message: '0', ttl: 1, data: { from: 'nas' } })
    expect(body(await run(`${API}/x/web-interface/view?aid=${AID}`)).data).toEqual({ from: 'nas' })
    expect(calls).toEqual([
      ['view', { bvid: BVID }],
      ['view', { bvid: BVID }],
    ])
  })

  it('passes through unarchived, timed out, missing ids and invalid answers', async () => {
    expect(await setup().run(`${API}/x/web-interface/view?bvid=BV1xx411c7mQ`)).toBeNull()
    expect(await setup({ state: 'timeout' }).run(`${API}/x/web-interface/view?bvid=${BVID}`)).toBeNull()
    expect(setup().run(`${API}/x/web-interface/view?foo=1`)).toBeNull()
    const invalid = setup(LOOKUP, { ok: true, data: { state: 'invalid', reason: 'x' } })
    expect(await invalid.run(`${API}/x/web-interface/view?bvid=${BVID}`)).toBeNull()
    expect(invalid.counts).toEqual(['view.invalid'])
    expect(await setup(LOOKUP, { ok: false, error: 'timeout' }).run(`${API}/x/web-interface/view?bvid=${BVID}`)).toBeNull()
  })
})

describe('danmaku', () => {
  const seg = (q: string) => `${API}/x/v2/dm/wbi/web/seg.so?type=1&${q}`

  it('answers archived cids with the protobuf bytes, keeping 304', async () => {
    const buf = new Uint8Array([8, 1]).buffer
    const { run, calls } = setup(LOOKUP, { ok: true, data: { state: 'ok', status: 200 }, buf })
    const answer = await run(seg(`oid=${CID}&pid=${AID}&segment_index=1`))
    expect(answer).toEqual({ status: 200, headers: { 'content-type': 'application/octet-stream' }, body: buf })
    expect(calls).toEqual([['dm', { oid: CID, pid: AID, segment: 1 }]])
    const past = setup(LOOKUP, { ok: true, data: { state: 'ok', status: 304 }, buf: new ArrayBuffer(0) })
    expect((await past.run(seg(`oid=${CID}&segment_index=9`)))?.status).toBe(304)
  })

  it('passes through other cids, other aids and other types', async () => {
    const { run, calls } = setup(LOOKUP, { ok: true, data: { state: 'ok', status: 200 }, buf: new ArrayBuffer(1) })
    expect(await run(seg(`oid=999&pid=${AID}&segment_index=1`))).toBeNull()
    expect(await run(seg(`oid=${CID}&pid=1&segment_index=1`))).toBeNull()
    expect(run(`${API}/x/v2/dm/web/seg.so?type=2&oid=${CID}&segment_index=1`)).toBeNull()
    expect(run(seg(`oid=${CID}&segment_index=0`))).toBeNull()
    expect(calls).toEqual([])
  })
})

describe('replies', () => {
  it('answers main pages of the archived aid with mode and pagination', async () => {
    const { run, calls } = setup()
    const pagination = '{"offset":"nas:3:20"}'
    const q = new URLSearchParams({ oid: String(AID), type: '1', mode: '3', pagination_str: pagination })
    expect(body(await run(`${API}/x/v2/reply/wbi/main?${q}`)).data).toEqual({ from: 'nas' })
    expect(calls).toEqual([['replyMain', { oid: AID, mode: 3, pagination }]])
  })

  it('answers sub-replies with paging defaults', async () => {
    const { run, calls } = setup()
    expect(await run(`${API}/x/v2/reply/reply?oid=${AID}&type=1&root=2`)).not.toBeNull()
    expect(calls).toEqual([['replyReply', { oid: AID, root: 2, pn: 1, ps: 10 }]])
  })

  it('passes through other aids, types, modes and page sizes', async () => {
    const { run, calls } = setup()
    expect(await run(`${API}/x/v2/reply/wbi/main?oid=12345&type=1&mode=3`)).toBeNull()
    expect(run(`${API}/x/v2/reply/wbi/main?oid=${AID}&type=11&mode=3`)).toBeNull()
    expect(run(`${API}/x/v2/reply/wbi/main?oid=${AID}&type=1&mode=1`)).toBeNull()
    expect(run(`${API}/x/v2/reply/reply?oid=${AID}&type=1&root=2&ps=50`)).toBeNull()
    expect(calls).toEqual([])
  })
})

describe('player v2 subtitles', () => {
  it('rewrites the original answer with placeholder subtitle URLs', async () => {
    const { run, original } = setup()
    const url = `${API}/x/player/wbi/v2?aid=${AID}&cid=${CID}`
    const out = body(await run(url))
    expect(original).toHaveBeenCalledWith(url)
    expect(out.data.login_mid).toBe(7)
    expect(out.data.subtitle.subtitles).toEqual([
      expect.objectContaining({ lan: 'zh-CN', subtitle_url: `https://bili-archive.invalid/subtitle/${CID}/zh-CN.json` }),
    ])
  })

  it('still answers when the original request fails, and passes unknown cids through', async () => {
    const s = setup()
    s.original.mockRejectedValueOnce(new Error('offline'))
    expect(body(await s.run(`${API}/x/player/wbi/v2?bvid=${BVID}&cid=${CID}`)).data.subtitle.subtitles).toHaveLength(1)
    expect(await s.run(`${API}/x/player/wbi/v2?bvid=${BVID}&cid=5`)).toBeNull()
  })
})

describe('subtitle placeholder', () => {
  it('answers BCC from the sandbox and never passes through', async () => {
    const ok = setup(LOOKUP, { ok: true, data: { state: 'ok', data: { body: [] } } })
    const answer = await ok.run(`https://bili-archive.invalid/subtitle/${CID}/zh-CN.json`)
    expect(answer?.status).toBe(200)
    expect(body(answer)).toEqual({ body: [] })
    expect(ok.calls).toEqual([['subtitle', { cid: CID, lang: 'zh-CN' }]])
    const missing = setup(LOOKUP, { ok: true, data: { state: 'missing' } })
    expect((await missing.run(`https://bili-archive.invalid/subtitle/${CID}/en.json`))?.status).toBe(404)
    const long = setup()
    expect((await long.run(`https://bili-archive.invalid/subtitle/${CID}/${'a'.repeat(40)}.json`))?.status).toBe(404)
    expect(long.calls).toEqual([])
  })
})
