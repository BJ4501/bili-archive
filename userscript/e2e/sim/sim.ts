// Simulated bilibili for the userscript e2e tests. Every browser request is answered locally:
//   https://www.bilibili.com/video/<bvid>/ , /list/...?bvid=  -> static/page.html (SSR-like)
//   https://www.bilibili.com/404                              -> dead video landing page (assumed, F-US-11)
//   https://www.bilibili.com/sim/*                             -> static files + dash.js from node_modules
//   https://api.bilibili.com/x/...                             -> "original" API data (title prefixed 模拟)
//   https://upos-sz-mirrorsim.bilivideo.com/...                -> NAS /media/track/{id} (Bearer added here)
//   https://*.hdslb.com/...                                    -> placeholder image / original BCC subtitle
// Any other non-local request is aborted and recorded; tests assert none happened.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BrowserContext, Route } from '@playwright/test'
import { ROOT, type SeedInfo } from '../env'
import { encodeSegment, type DanmakuElem } from './protobuf'

const STATIC = join(ROOT, 'e2e', 'sim', 'static')
const DASHJS = join(ROOT, 'node_modules', 'dashjs', 'dist', 'modern', 'umd', 'dash.all.min.js')
export const CDN = 'https://upos-sz-mirrorsim.bilivideo.com'
const ORIGIN = 'https://www.bilibili.com'
const PREFIX = '（模拟）'
const SEGMENT_SECONDS = 360
const PAGE_SIZE = 20
const ORIGINAL_COMMENTS = 45
const SUB_REPLIES = 3
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost'])
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)
const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'access-control-allow-origin': ORIGIN,
  'access-control-allow-credentials': 'true',
}

type Json = Record<string, unknown>

export interface SimPage {
  cid: number
  page: number
  part: string
  duration: number
}

export interface SimVideo {
  bvid: string
  aid: number
  title: string
  desc: string
  duration: number
  owner: { mid: number; name: string; face: string }
  pages: SimPage[]
  error: { code: number; message: string } | null
}

/** How a dead video page reaches the (assumed) landing page: not at all, by script, by HTTP 302. */
export type LandingMode = 'none' | 'client' | 'server'
export const LANDING_PATH = '/404'
const CLIENT_JUMP_MS = 300

export interface Write {
  path: string
  body: Record<string, string>
}

async function nasJson(nas: string, token: string, path: string): Promise<Json> {
  const response = await fetch(`${nas}${path}`, { headers: { Authorization: `Bearer ${token}` } })
  if (!response.ok) throw new Error(`sim setup: ${path} -> HTTP ${response.status}`)
  return ((await response.json()) as { data: Json }).data
}

function fromView(view: Json, error: SimVideo['error']): SimVideo {
  const pages = (view.pages as Json[]).map((p) => ({
    cid: Number(p.cid),
    page: Number(p.page),
    part: String(p.part),
    duration: Number(p.duration),
  }))
  return {
    bvid: String(view.bvid),
    aid: Number(view.aid),
    title: PREFIX + String(view.title),
    desc: `${PREFIX}原站简介`,
    duration: Number(view.duration),
    owner: { mid: 1, name: `${PREFIX}UP主`, face: 'https://i0.hdslb.com/bfs/face/sim.jpg' },
    pages,
    error,
  }
}

function rewritePlayurl(data: Json): Json {
  const copy = structuredClone(data)
  const dash = copy.dash as { video: Json[]; audio: Json[] | null }
  const deadline = Math.floor(Date.now() / 1000) + 7200
  for (const track of [...dash.video, ...(dash.audio ?? [])]) {
    const id = /\/media\/track\/(\d+)/.exec(String(track.baseUrl))?.[1]
    if (!id) throw new Error(`sim setup: unexpected direct URL ${String(track.baseUrl)}`)
    const url = `${CDN}/upgcxcode/sim/${id}.m4s?e=sim&deadline=${deadline}&os=upos&og=sim`
    track.baseUrl = track.base_url = url
    track.backupUrl = track.backup_url = [url]
  }
  copy.from = 'local'
  copy.result = 'suee'
  return copy
}

const htmlEscape = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const scriptJson = (value: unknown): string =>
  JSON.stringify(value).replace(/</g, '\\u003c')

export class Sim {
  readonly external: string[] = []
  readonly unexpected: string[] = []
  readonly api: string[] = []
  readonly cdn: string[] = []
  readonly writes: Write[] = []
  lateScript: string | null = null
  landing: LandingMode = 'none'
  private template = ''

  private constructor(
    readonly nas: string,
    private readonly token: string,
    readonly videos: Map<string, SimVideo>,
    private readonly playurls: Map<number, Json>,
    private readonly fallbackPlayurl: Json,
  ) {}

  static async create(nas: string, seed: SeedInfo): Promise<Sim> {
    const token = seed.token
    const videos = new Map<string, SimVideo>()
    const main = fromView(await nasJson(nas, token, `/compat/view?bvid=${seed.videos.main}`), null)
    videos.set(main.bvid, main)
    const deletedView = await nasJson(nas, token, `/compat/view?bvid=${seed.videos.deleted}`)
    videos.set(seed.videos.deleted, fromView(deletedView, { code: 404, message: '啥都木有' }))
    const un = seed.unarchived
    videos.set(un.bvid, {
      bvid: un.bvid,
      aid: Number(un.aid),
      title: `${PREFIX}未收录视频`,
      desc: `${PREFIX}这个视频不在 NAS 里`,
      duration: main.pages[0]?.duration ?? 4,
      owner: { mid: 2, name: `${PREFIX}另一位UP主`, face: 'https://i0.hdslb.com/bfs/face/sim2.jpg' },
      pages: [{ cid: Number(un.cid), page: 1, part: 'P1', duration: main.pages[0]?.duration ?? 4 }],
      error: null,
    })
    const playurls = new Map<number, Json>()
    for (const page of main.pages) {
      const data = await nasJson(nas, token, `/compat/playurl?bvid=${main.bvid}&cid=${page.cid}&mode=direct`)
      playurls.set(page.cid, rewritePlayurl(data))
    }
    const fallback = playurls.get(main.pages[0]!.cid)!
    const sim = new Sim(nas, token, videos, playurls, fallback)
    sim.template = await readFile(join(STATIC, 'page.html'), 'utf-8')
    return sim
  }

  /** Serves a video bilibili reports as deleted like a normal page (archived UGC on a live page). */
  alive(bvid: string): void {
    const video = this.videos.get(bvid)
    if (!video) throw new Error(`sim: unknown video ${bvid}`)
    video.error = null
  }

  /** Serves a video like bilibili serves a deleted one. */
  kill(bvid: string): void {
    const video = this.videos.get(bvid)
    if (!video) throw new Error(`sim: unknown video ${bvid}`)
    video.error = { code: 404, message: '啥都木有' }
  }

  isDead(pathname: string, search: URLSearchParams): boolean {
    const bvid = /^\/video\/(BV\w+)/.exec(pathname)?.[1] ?? search.get('bvid') ?? ''
    const video = this.videos.get(bvid)
    return !video || !!video.error || search.has('sim_error')
  }

  /** Removes and returns the recorded external requests a test expects (e.g. Worker hook off). */
  takeExternal(match: (url: string) => boolean): string[] {
    const taken = this.external.filter(match)
    this.external.splice(0, this.external.length, ...this.external.filter((url) => !match(url)))
    return taken
  }

  url(bvid: string, query = ''): string {
    return `${ORIGIN}/video/${bvid}/${query ? `?${query.replace(/^\?/, '')}` : ''}`
  }

  playurl(cid: number): Json {
    return this.playurls.get(cid) ?? this.fallbackPlayurl
  }

  private byAid(aid: number): SimVideo | undefined {
    return [...this.videos.values()].find((v) => v.aid === aid)
  }

  private byCid(cid: number): { video: SimVideo; page: SimPage } | undefined {
    for (const video of this.videos.values()) {
      const page = video.pages.find((p) => p.cid === cid)
      if (page) return { video, page }
    }
    return undefined
  }

  view(video: SimVideo): Json {
    const first = video.pages[0]!
    return {
      bvid: video.bvid,
      aid: video.aid,
      videos: video.pages.length,
      title: video.title,
      desc: video.desc,
      duration: video.duration,
      pic: 'https://i0.hdslb.com/bfs/archive/sim.jpg',
      owner: video.owner,
      cid: first.cid,
      pages: video.pages.map((p) => ({ ...p, from: 'vupload', vid: '', weblink: '' })),
      stat: { aid: video.aid, view: 1, danmaku: 1, reply: ORIGINAL_COMMENTS, favorite: 1, coin: 1, share: 1, like: 1 },
    }
  }

  html(pathname: string, search: URLSearchParams): string {
    if (pathname === LANDING_PATH) {
      const body = '<div class="sim-error"><h1 class="error-title">出错啦！</h1><p>你所访问的页面不存在</p></div>'
      return this.render('出错啦！', '', body, { error: { code: 404, message: '' } })
    }
    const fromPath = /^\/video\/(BV\w+)/.exec(pathname)?.[1]
    const bvid = fromPath ?? search.get('bvid') ?? ''
    const video = this.videos.get(bvid)
    const error = !video || video.error || search.has('sim_error')
    if (error) {
      const state = { bvid, aid: null, videoData: null, error: video?.error ?? { code: 404, message: '啥都木有' } }
      const jump = this.landing === 'client' ? `<script>setTimeout(function(){location.replace('${LANDING_PATH}')},${CLIENT_JUMP_MS})</script>` : ''
      const body = `<div class="sim-error"><h1 class="error-title">视频去哪了呢？</h1><p>啥都木有</p></div>${jump}`
      return this.render('视频去哪了呢？', '', body, state)
    }
    const p = Number(search.get('p') ?? 1)
    const page = video.pages.find((x) => x.page === p) ?? video.pages[0]!
    const playinfo = { code: 0, message: '0', ttl: 1, data: this.playurl(page.cid) }
    const related = [...this.videos.values()]
      .filter((v) => v.bvid !== bvid && !v.error)
      .map((v) => `<a href="/video/${v.bvid}/" data-bvid="${v.bvid}">${htmlEscape(v.title)}</a>`)
      .join('')
    const body = [
      `<h1 class="video-title">${htmlEscape(video.title)}</h1>`,
      `<div class="desc" id="v_desc">${htmlEscape(video.desc)}</div>`,
      '<div id="player"><video id="v" muted autoplay playsinline></video><div id="dm-layer"></div><div id="sim-subtitle"></div></div>',
      '<div class="sim-row"><input id="dm-input" placeholder="发个友善的弹幕见证当下"><button id="dm-send">发送</button></div>',
      `<div class="sim-related">相关视频：${related}</div>`,
      '<bili-comments id="comments"></bili-comments>',
    ].join('\n')
    const state = { aid: video.aid, bvid: video.bvid, p: page.page, videoData: { ...this.view(video), cid: page.cid }, error: {} }
    return this.render(video.title, `<script>window.__playinfo__=${scriptJson(playinfo)}</script>`, body, state)
  }

  private render(title: string, playinfo: string, body: string, state: unknown): string {
    const late = this.lateScript === null ? '' : `<script>${this.lateScript.replace(/<\/script/gi, '<\\/script')}</script>`
    return this.template
      .replace('{{TITLE}}', () => htmlEscape(title))
      .replace('{{PLAYINFO}}', () => playinfo)
      .replace('{{BODY}}', () => body)
      .replace('{{INITIAL_STATE}}', () => scriptJson(state))
      .replace('<!--late-inject-->', () => late)
  }

  danmaku(cid: number, segment: number): Buffer | null {
    const found = this.byCid(cid)
    const duration = found?.page.duration ?? 4
    if (segment < 1 || segment > Math.max(1, Math.ceil(duration / SEGMENT_SECONDS))) return null
    const elems: DanmakuElem[] = []
    const start = (segment - 1) * SEGMENT_SECONDS
    const end = Math.min(duration, segment * SEGMENT_SECONDS)
    for (let s = start; s < end; s += duration > 60 ? 10 : 1) {
      elems.push({
        id: 8_000_000 + s,
        progress: s * 1000 + 300,
        mode: 1,
        fontsize: 25,
        color: 0x88ccff,
        midHash: 'sim',
        content: `${PREFIX}原站弹幕 ${s}s`,
        ctime: 1_700_000_000,
      })
    }
    return encodeSegment(elems)
  }

  private comment(aid: number, n: number, root = 0): Json {
    const rpid = root ? root * 100 + n : 900_000 + n
    return {
      rpid,
      rpid_str: String(rpid),
      oid: aid,
      type: 1,
      mid: 5000 + n,
      root,
      parent: root,
      rcount: !root && n < 3 ? SUB_REPLIES : 0,
      count: !root && n < 3 ? SUB_REPLIES : 0,
      like: ORIGINAL_COMMENTS - n,
      ctime: 1_700_000_000 + n * 60,
      member: { mid: String(5000 + n), uname: `${PREFIX}用户${n}`, avatar: 'https://i0.hdslb.com/bfs/face/sim.jpg' },
      content: { message: root ? `${PREFIX}楼中楼 ${n}` : `${PREFIX}原站评论 ${n}` },
      replies: [],
      reply_control: { time_desc: '1天前发布' },
    }
  }

  replyMain(aid: number, mode: number, paginationStr: string | null): Json {
    let offset = 0
    try {
      const raw = String((JSON.parse(paginationStr || '{}') as { offset?: unknown }).offset ?? '')
      offset = Number(/^sim:\d+:(\d+)$/.exec(raw)?.[1] ?? 0)
    } catch {
      offset = 0
    }
    const all = Array.from({ length: ORIGINAL_COMMENTS }, (_, n) => this.comment(aid, n))
    if (mode === 2) all.reverse()
    const replies = all.slice(offset, offset + PAGE_SIZE)
    const next = offset + PAGE_SIZE
    const isEnd = next >= all.length
    return {
      cursor: {
        is_begin: offset === 0,
        prev: 0,
        next: 0,
        is_end: isEnd,
        mode,
        all_count: ORIGINAL_COMMENTS,
        support_mode: [2, 3],
        name: mode === 2 ? '最新评论' : '热门评论',
        pagination_reply: isEnd ? {} : { next_offset: `sim:${mode}:${next}` },
      },
      replies,
      top_replies: [],
      upper: { mid: 1 },
      config: { showtopic: 1, show_up_flag: true, read_only: false },
    }
  }

  replyReply(aid: number, root: number, pn: number, ps: number): Json {
    const all = Array.from({ length: SUB_REPLIES }, (_, n) => this.comment(aid, n + 1, root))
    return {
      page: { num: pn, size: ps, count: all.length },
      replies: all.slice((pn - 1) * ps, pn * ps),
      root: this.comment(aid, root - 900_000),
      upper: { mid: 1 },
    }
  }

  async install(context: BrowserContext): Promise<void> {
    // Playwright: the most recently registered matching route wins -> catch-all first.
    await context.route('**/*', (route) => this.catchAll(route))
    await context.route(/^https:\/\/www\.bilibili\.com\/(video\/|list\/|404(?:[?#]|$))/, (route) => this.page(route))
    await context.route(`${ORIGIN}/sim/**`, (route) => this.static(route))
    await context.route('https://api.bilibili.com/**', (route) => this.apiRoute(route))
    await context.route(`${CDN}/**`, (route) => this.cdnRoute(route))
    await context.route(/^https:\/\/[a-z0-9.-]+\.hdslb\.com\//, (route) => this.hdslb(route))
  }

  private async catchAll(route: Route): Promise<void> {
    const url = new URL(route.request().url())
    if (LOCAL_HOSTS.has(url.hostname)) return route.continue()
    this.external.push(url.href)
    return route.abort('blockedbyclient')
  }

  private async page(route: Route): Promise<void> {
    const url = new URL(route.request().url())
    if (this.landing === 'server' && url.pathname !== LANDING_PATH && this.isDead(url.pathname, url.searchParams)) {
      const location = `${ORIGIN}${LANDING_PATH}?from_url=${encodeURIComponent(url.href)}`
      return route.fulfill({ status: 302, headers: { location } })
    }
    await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: this.html(url.pathname, url.searchParams) })
  }

  private async static(route: Route): Promise<void> {
    const name = new URL(route.request().url()).pathname.replace(/^\/sim\//, '')
    if (name === 'dash.all.min.js') return route.fulfill({ path: DASHJS, contentType: 'text/javascript' })
    if (!/^[a-z-]+\.js$/.test(name)) return route.fulfill({ status: 404, body: '' })
    return route.fulfill({ path: join(STATIC, name), contentType: 'text/javascript' })
  }

  private json(route: Route, data: unknown, code = 0, message = '0'): Promise<void> {
    return route.fulfill({ status: 200, headers: JSON_HEADERS, body: JSON.stringify({ code, message, ttl: 1, data }) })
  }

  private async apiRoute(route: Route): Promise<void> {
    const request = route.request()
    const url = new URL(request.url())
    const q = url.searchParams
    const path = url.pathname
    if (request.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: { ...JSON_HEADERS, 'access-control-allow-headers': 'content-type' } })
    }
    this.api.push(`${request.method()} ${path}`)
    if (request.method() === 'POST' && /^\/x\/v2\/(dm\/post|reply\/add|reply\/action)$/.test(path)) {
      this.writes.push({ path, body: Object.fromEntries(new URLSearchParams(request.postData() ?? '')) })
      return this.json(route, {})
    }
    if (request.method() !== 'GET') return this.reject(route)
    if (/^\/x\/player\/(wbi\/)?playurl$/.test(path)) return this.json(route, this.playurl(Number(q.get('cid'))))
    if (/^\/x\/web-interface\/(wbi\/)?view$/.test(path)) {
      const video = q.has('bvid') ? this.videos.get(q.get('bvid')!) : this.byAid(Number(q.get('aid')))
      if (!video || video.error) return this.json(route, null, -404, '啥都木有')
      return this.json(route, this.view(video))
    }
    if (path === '/x/player/wbi/v2') {
      const cid = Number(q.get('cid'))
      const subtitles = [
        {
          id: 1,
          id_str: '1',
          lan: 'zh-CN',
          lan_doc: '中文（中国）',
          is_lock: false,
          subtitle_url: `//aisubtitle.hdslb.com/bfs/subtitle/sim-${cid}-zh-CN.json`,
          type: 0,
          ai_type: 0,
          ai_status: 0,
        },
      ]
      return this.json(route, {
        aid: Number(q.get('aid')),
        bvid: q.get('bvid') ?? '',
        cid,
        subtitle: { allow_submit: false, lan: '', lan_doc: '', subtitles },
      })
    }
    if (/^\/x\/v2\/dm\/(wbi\/)?web\/seg\.so$/.test(path)) {
      const body = this.danmaku(Number(q.get('oid')), Number(q.get('segment_index')))
      if (!body) return route.fulfill({ status: 304, headers: JSON_HEADERS, body: '' })
      return route.fulfill({ status: 200, headers: { ...JSON_HEADERS, 'content-type': 'application/octet-stream' }, body })
    }
    if (path === '/x/v2/reply/wbi/main') {
      return this.json(route, this.replyMain(Number(q.get('oid')), Number(q.get('mode') ?? 3), q.get('pagination_str')))
    }
    if (path === '/x/v2/reply/reply') {
      const data = this.replyReply(Number(q.get('oid')), Number(q.get('root')), Number(q.get('pn') ?? 1), Number(q.get('ps') ?? 10))
      return this.json(route, data)
    }
    return this.reject(route)
  }

  private reject(route: Route): Promise<void> {
    this.unexpected.push(`${route.request().method()} ${route.request().url()}`)
    return route.abort('blockedbyclient')
  }

  private async cdnRoute(route: Route): Promise<void> {
    const request = route.request()
    const cors = {
      'access-control-allow-origin': ORIGIN,
      'access-control-allow-headers': 'range',
      'access-control-expose-headers': 'Content-Range, Content-Length',
    }
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    const id = /\/upgcxcode\/sim\/(\d+)\.m4s/.exec(request.url())?.[1]
    if (!id) return this.reject(route)
    const range = await request.headerValue('range')
    this.cdn.push(`${id} ${range ?? ''}`)
    const headers: Record<string, string> = { Authorization: `Bearer ${this.token}` }
    if (range) headers.Range = range
    const response = await fetch(`${this.nas}/media/track/${id}`, { headers, signal: AbortSignal.timeout(15_000) })
    const passed: Record<string, string> = { ...cors }
    for (const name of ['content-type', 'content-range', 'accept-ranges']) {
      const value = response.headers.get(name)
      if (value) passed[name] = value
    }
    await route.fulfill({ status: response.status, headers: passed, body: Buffer.from(await response.arrayBuffer()) })
  }

  private async hdslb(route: Route): Promise<void> {
    const url = new URL(route.request().url())
    const cors = { 'access-control-allow-origin': ORIGIN, 'access-control-allow-credentials': 'true' }
    if (url.hostname === 'aisubtitle.hdslb.com') {
      const body = {
        font_size: 0.4,
        font_color: '#FFFFFF',
        background_alpha: 0.5,
        background_color: '#9C27B0',
        Stroke: 'none',
        body: [
          { from: 0, to: 2, sid: 1, location: 2, content: `${PREFIX}原站字幕 第一句` },
          { from: 2, to: 4, sid: 2, location: 2, content: `${PREFIX}原站字幕 第二句` },
        ],
      }
      return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    }
    return route.fulfill({ status: 200, headers: cors, contentType: 'image/png', body: PNG })
  }
}
