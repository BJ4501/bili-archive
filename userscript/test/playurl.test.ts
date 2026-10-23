import { describe, expect, it } from 'vitest'
import recorded from '../../server/tests/fixtures/bili/playurl.json'
import { checkPlayurl, directUrl, proxyUrl } from '../src/shared/playurl'

type Json = Record<string, any>

const NAS = 'http://127.0.0.1:18687'

/** The recorded bilibili playurl with every media URL pointed at NAS tracks, like /compat/playurl. */
function compat(url: (n: number) => string): Json {
  const data = structuredClone(recorded.data) as Json
  let n = 0
  for (const track of [...data.dash.video, ...(data.dash.audio ?? [])]) {
    const u = url(++n)
    track.baseUrl = track.base_url = u
    track.backupUrl = track.backup_url = [u]
  }
  return data
}

const proxied = () => compat((n) => `https://bili-archive.invalid/track/${n}`)
const direct = () => compat((n) => `${NAS}/media/track/${n}?exp=1&tid=2&sig=abc`)

describe('checkPlayurl', () => {
  it('accepts the recorded structure with placeholder URLs in proxy mode', () => {
    const result = checkPlayurl(proxied(), proxyUrl)
    expect(result.ok).toBe(true)
  })

  it('accepts signed NAS URLs in direct mode only', () => {
    expect(checkPlayurl(direct(), directUrl(NAS)).ok).toBe(true)
    expect(checkPlayurl(direct(), proxyUrl)).toEqual({ ok: false, reason: 'track baseUrl/base_url' })
    expect(checkPlayurl(direct(), directUrl('http://127.0.0.1:1'))).toMatchObject({ ok: false })
  })

  it('rejects original CDN URLs', () => {
    expect(checkPlayurl(structuredClone(recorded.data), proxyUrl)).toMatchObject({ ok: false })
  })

  it('removes durl and nulls missing dolby/flac without touching the input', () => {
    const data: Json = { ...proxied(), durl: [{ url: 'x' }] }
    delete data.dash.flac
    delete data.dash.dolby
    const result = checkPlayurl(data, proxyUrl)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.data).not.toHaveProperty('durl')
    expect((result.data.dash as Json).flac).toBeNull()
    expect((result.data.dash as Json).dolby).toBeNull()
    expect(data.durl).toBeDefined()
  })

  it.each<[string, (d: Json) => void, string]>([
    ['no dash', (d) => delete d.dash, 'no dash'],
    ['empty video', (d) => (d.dash.video = []), 'dash.video empty'],
    ['backup URL elsewhere', (d) => (d.dash.video[0].backup_url = ['https://cdn.example/x.m4s']), 'track backupUrl/backup_url'],
    ['missing snake URL', (d) => delete d.dash.audio[0].base_url, 'track baseUrl/base_url'],
    ['missing segment_base', (d) => delete d.dash.video[0].segment_base, 'track SegmentBase/segment_base'],
    ['bad indexRange', (d) => (d.dash.video[0].SegmentBase.indexRange = 'x'), 'track segment ranges'],
    ['string id', (d) => (d.dash.video[0].id = '32'), 'track id'],
    ['quality not offered', (d) => (d.quality = 6), 'quality'],
    ['empty accept_quality', (d) => (d.accept_quality = []), 'accept_quality'],
    ['foreign support format', (d) => d.support_formats.push({ quality: 6 }), 'support_formats'],
  ])('rejects %s', (_, mutate, reason) => {
    const data = proxied()
    mutate(data)
    expect(checkPlayurl(data, proxyUrl)).toEqual({ ok: false, reason })
  })

  it('checks dolby and flac tracks too', () => {
    const data = proxied()
    data.dash.flac = { display: true, audio: { ...data.dash.audio[0], baseUrl: 'https://cdn.example/flac.m4s' } }
    expect(checkPlayurl(data, proxyUrl)).toMatchObject({ ok: false })
  })
})
