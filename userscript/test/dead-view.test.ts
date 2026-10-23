import { describe, expect, it } from 'vitest'
import type { DeadPage } from '../src/sandbox/state'
import { deadView, watchUrl } from '../src/sandbox/ui/dead'

const BV = 'BV17x411w7KC'
const NAS = 'http://192.168.1.10:8686'
const page = (lookup: DeadPage['lookup']): DeadPage => ({ bvid: BV, source: 'state', code: 404, lookup })

describe('deadView', () => {
  it('links to the NAS watch page when archived', () => {
    const data = { aid: 1, bvid: BV, duration: 1, remote_status: 'deleted', archive_status: 'complete', title: '标题', desc: '', pages: [] }
    expect(deadView(page({ state: 'archived', data }), NAS)).toEqual({
      bvid: BV,
      text: `此视频在 B 站已失效，NAS 已收录：标题（${BV}）`,
      link: `${NAS}/watch/${BV}`,
    })
  })

  it('says NAS has no copy, is still asking or failed, without a link', () => {
    expect(deadView(page({ state: 'missing' }), NAS)).toEqual({ bvid: BV, text: `此视频在 B 站已失效，NAS 未收录（${BV}）`, link: null })
    expect(deadView(page({ state: 'pending' }), NAS).link).toBeNull()
    const error = deadView(page({ state: 'error', message: 'HTTP 502' }), NAS)
    expect(error).toEqual({ bvid: BV, text: `此视频在 B 站已失效（${BV}），NAS 查询失败：HTTP 502`, link: null })
  })

  it('builds the watch URL under a base path', () => {
    expect(watchUrl('https://nas.example/bili', BV)).toBe(`https://nas.example/bili/watch/${BV}`)
  })
})
