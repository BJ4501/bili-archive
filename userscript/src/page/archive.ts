// F-US-7/8/9/10: view, danmaku segments, comments and subtitles of an archived video are
// answered from /compat/* through the sandbox; anything else (not archived, other aid/cid,
// lookup slower than 2 s, NAS failure, failed structure check) goes to bilibili unchanged.

import { REPLY_PS_MAX, type Op, type OpArgs, type ResponseMessage } from '../shared/bridge'
import { aidToBvid } from '../shared/bvid'
import { rewritePlayerV2, subtitleEntries } from '../shared/compat'
import { RULES, isBvid, type RuleName } from '../shared/rules'
import type { CompatReply } from '../sandbox/compat'
import type { LookupData } from '../sandbox/lookup'
import type { Answer, Counter, Handler, Handlers, NetRequest } from './net'
import type { PageLookups } from './playurl'

const COMPAT_TIMEOUT_MS = 15_000
const DM_TYPE_VIDEO = '1'
const REPLY_TYPE_VIDEO = '1'
const REPLY_MODES = [2, 3]
const MAX_LANG = 32

export interface ArchiveDeps {
  lookups: Pick<PageLookups, 'wait'>
  currentBvid(): string | null
  request<O extends Op>(op: O, args: OpArgs[O], timeoutMs: number): Promise<ResponseMessage>
  /** GET through the unhooked fetch, parsed as JSON. */
  original(url: string): Promise<unknown>
  counter: Counter
}

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' }
const json = (value: unknown, status = 200): Answer => ({ status, headers: JSON_HEADERS, body: JSON.stringify(value) })
const envelope = (data: unknown) => ({ code: 0, message: '0', ttl: 1, data })

const positive = (value: string | null): number | null => {
  const n = value === null || value === '' ? NaN : Number(value)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

function bvidOf(q: URLSearchParams, aidKey: string, current: string | null): string | null {
  const bvid = q.get('bvid')
  if (isBvid(bvid)) return bvid
  const aid = q.get(aidKey)
  return aid ? aidToBvid(aid) : current
}

const isCompatReply = (value: unknown): value is CompatReply =>
  typeof value === 'object' && value !== null && typeof (value as { state?: unknown }).state === 'string'

async function archived(deps: ArchiveDeps, bvid: string | null): Promise<LookupData | null> {
  if (!bvid) return null
  const lookup = await deps.lookups.wait(bvid)
  return lookup.state === 'archived' ? lookup.data : null
}

async function compat<O extends Op>(deps: ArchiveDeps, rule: RuleName, op: O, args: OpArgs[O]): Promise<Answer | null> {
  const res = await deps.request(op, args, COMPAT_TIMEOUT_MS)
  if (!res.ok || !isCompatReply(res.data)) return null
  if (res.data.state === 'invalid') deps.counter.count(rule, 'invalid')
  return res.data.state === 'ok' ? json(envelope(res.data.data)) : null
}

type Decide = (q: URLSearchParams, request: NetRequest) => Promise<Answer | null> | null

const handler =
  (decide: Decide): Handler =>
  (request) =>
    decide(new URL(request.url).searchParams, request)

export function viewHandler(deps: ArchiveDeps): Handler {
  return handler((q) => {
    const bvid = bvidOf(q, 'aid', null)
    if (!bvid) return null
    return archived(deps, bvid).then((data) => (data ? compat(deps, 'view', 'view', { bvid }) : null))
  })
}

export function dmHandler(deps: ArchiveDeps): Handler {
  return handler((q) => {
    const oid = positive(q.get('oid'))
    const pid = positive(q.get('pid'))
    const segment = positive(q.get('segment_index'))
    if (!oid || !segment || (q.has('type') && q.get('type') !== DM_TYPE_VIDEO)) return null
    const bvid = pid ? aidToBvid(String(pid)) : deps.currentBvid()
    return archived(deps, bvid).then(async (data) => {
      if (!data?.pages.some((p) => p.cid === oid) || (pid && pid !== data.aid)) return null
      const res = await deps.request('dm', { oid, pid, segment }, COMPAT_TIMEOUT_MS)
      const reply = res.data as { state?: unknown; status?: unknown } | undefined
      if (!res.ok || reply?.state !== 'ok' || !res.buf || (reply.status !== 200 && reply.status !== 304)) return null
      return { status: reply.status, headers: { 'content-type': 'application/octet-stream' }, body: res.buf }
    })
  })
}

function replyVideo(deps: ArchiveDeps, q: URLSearchParams): Promise<number | null> | null {
  const oid = positive(q.get('oid'))
  if (!oid || (q.has('type') && q.get('type') !== REPLY_TYPE_VIDEO)) return null
  return archived(deps, aidToBvid(String(oid))).then((data) => (data?.aid === oid ? oid : null))
}

export function replyMainHandler(deps: ArchiveDeps): Handler {
  return handler((q) => {
    const mode = Number(q.get('mode') ?? 3)
    if (!REPLY_MODES.includes(mode)) return null
    const pagination = q.get('pagination_str')
    return replyVideo(deps, q)?.then((oid) => (oid ? compat(deps, 'replyMain', 'replyMain', { oid, mode, pagination }) : null)) ?? null
  })
}

export function replyReplyHandler(deps: ArchiveDeps): Handler {
  return handler((q) => {
    const root = positive(q.get('root'))
    const pn = q.has('pn') ? positive(q.get('pn')) : 1
    const ps = q.has('ps') ? positive(q.get('ps')) : 10
    if (!root || !pn || !ps || ps > REPLY_PS_MAX) return null
    return (
      replyVideo(deps, q)?.then((oid) => (oid ? compat(deps, 'replyReply', 'replyReply', { oid, root, pn, ps }) : null)) ?? null
    )
  })
}

export function playerV2Handler(deps: ArchiveDeps): Handler {
  return handler((q, request) => {
    const cid = positive(q.get('cid'))
    const bvid = bvidOf(q, 'aid', deps.currentBvid())
    if (!cid || !bvid) return null
    return archived(deps, bvid).then(async (data) => {
      const page = data?.pages.find((p) => p.cid === cid)
      if (!data || !page) return null
      const original = await deps.original(request.url).catch(() => null)
      const entries = subtitleEntries(cid, page.subtitles)
      return json(rewritePlayerV2(original, { aid: data.aid, bvid: data.bvid, cid }, entries))
    })
  })
}

/** Placeholder subtitle URLs never go to the network: a failure is a 404 JSON answer. */
export function subtitleHandler(deps: Pick<ArchiveDeps, 'request' | 'counter'>): Handler {
  return async (request) => {
    const match = RULES.placeholder.subtitle.exec(request.url)
    const cid = positive(match?.[1] ?? null)
    const lang = match?.[2] ?? ''
    if (!cid || lang.length > MAX_LANG) return json({ code: -400, message: 'bad subtitle url' }, 404)
    const res = await deps.request('subtitle', { cid, lang }, COMPAT_TIMEOUT_MS)
    const reply = res.ok && isCompatReply(res.data) ? res.data : null
    if (reply?.state === 'ok') return json(reply.data)
    if (reply?.state === 'invalid') deps.counter.count('subtitle', 'invalid')
    return json({ code: -404, message: res.error ?? 'subtitle not available' }, 404)
  }
}

export function archiveHandlers(deps: ArchiveDeps): Handlers {
  return {
    view: viewHandler(deps),
    dmSeg: dmHandler(deps),
    replyMain: replyMainHandler(deps),
    replyReply: replyReplyHandler(deps),
    playerV2: playerV2Handler(deps),
    subtitle: subtitleHandler(deps),
  }
}
