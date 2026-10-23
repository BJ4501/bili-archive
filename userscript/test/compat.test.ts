import { describe, expect, it } from 'vitest'
import reply from '../../server/tests/fixtures/bili/reply.json'
import view from '../../server/tests/fixtures/bili/view.json'
import {
  checkBcc,
  checkReplyMain,
  checkReplyReply,
  checkView,
  rewritePlayerV2,
  subtitleEntries,
} from '../src/shared/compat'
import { RULES } from '../src/shared/rules'

type Json = Record<string, any>

describe('compat checks', () => {
  it('accepts the recorded view for its own bvid only', () => {
    const data = structuredClone(view.data) as Json
    expect(checkView(data, data.bvid).ok).toBe(true)
    expect(checkView(data, 'BV17x411w7KC')).toEqual({ ok: false, reason: 'view bvid/aid' })
    expect(checkView({ ...data, pages: [{}] }, data.bvid).ok).toBe(false)
    expect(checkView({ ...data, title: null }, data.bvid).ok).toBe(false)
  })

  it('accepts the recorded reply page and rejects a missing cursor or replies', () => {
    const data = structuredClone(reply.data) as Json
    expect(checkReplyMain(data).ok).toBe(true)
    expect(checkReplyMain({ ...data, cursor: undefined }).ok).toBe(false)
    expect(checkReplyMain({ ...data, replies: null }).ok).toBe(false)
    expect(checkReplyMain({ ...data, top_replies: null }).ok).toBe(true)
  })

  it('checks reply/reply page and replies', () => {
    expect(checkReplyReply({ page: { num: 1, size: 10, count: 2 }, replies: [{}, {}] }).ok).toBe(true)
    expect(checkReplyReply({ page: {}, replies: [] }).ok).toBe(false)
    expect(checkReplyReply({ page: { count: 0 }, replies: null }).ok).toBe(false)
  })

  it('checks BCC lines', () => {
    expect(checkBcc({ body: [{ from: 0, to: 1, content: 'a' }] }).ok).toBe(true)
    expect(checkBcc({ body: [{ from: '0', to: 1, content: 'a' }] }).ok).toBe(false)
    expect(checkBcc([]).ok).toBe(false)
  })
})

describe('player v2 subtitles', () => {
  const entries = subtitleEntries(270001, [
    { lan: 'zh-CN', lan_doc: '中文（中国）' },
    { lan: 'ai-zh', lan_doc: '中文（自动生成）' },
  ])

  it('builds placeholder subtitle entries with bilibili field names', () => {
    expect(entries).toEqual([
      {
        id: 27000101,
        id_str: '27000101',
        lan: 'zh-CN',
        lan_doc: '中文（中国）',
        is_lock: false,
        subtitle_url: 'https://bili-archive.invalid/subtitle/270001/zh-CN.json',
        type: 0,
        ai_type: 0,
        ai_status: 0,
      },
      expect.objectContaining({ lan: 'ai-zh', type: 1, ai_status: 2 }),
    ])
    for (const e of entries) expect(RULES.placeholder.subtitle.test(String(e.subtitle_url))).toBe(true)
  })

  it('replaces only the subtitle list of a successful answer', () => {
    const original = { code: 0, message: '0', ttl: 1, data: { aid: 1, cid: 2, login_mid: 0, subtitle: { allow_submit: true, lan: '', lan_doc: '', subtitles: [{ id: 9 }] } } }
    const out = rewritePlayerV2(original, { aid: 1, bvid: 'BV17x411w7KC', cid: 2 }, entries) as Json
    expect(out.data.login_mid).toBe(0)
    expect(out.data.subtitle.allow_submit).toBe(true)
    expect(out.data.subtitle.subtitles).toEqual(entries)
    expect(original.data.subtitle.subtitles).toEqual([{ id: 9 }])
  })

  it('builds a minimal answer when the original failed', () => {
    const out = rewritePlayerV2({ code: -404, data: null }, { aid: 1, bvid: 'BV17x411w7KC', cid: 2 }, []) as Json
    expect(out).toEqual({
      code: 0,
      message: '0',
      ttl: 1,
      data: { aid: 1, bvid: 'BV17x411w7KC', cid: 2, subtitle: { allow_submit: false, lan: '', lan_doc: '', subtitles: [] } },
    })
  })
})
