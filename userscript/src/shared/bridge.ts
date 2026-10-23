// F-US-1 / F-US-14: postMessage protocol between the page hook and the sandbox.
// Every message carries the namespace and a random channel id; the sandbox only answers
// whitelisted read-only operations with validated arguments.

import { RULE_NAMES, isBvid, type RuleName } from './rules'

export const NS = 'bili-archive'
export const MAX_ERRORS = 20
const MAX_TEXT = 300
const MAX_OBSERVED = 20
const MAX_PAGINATION = 500
export const REPLY_PS_MAX = 49

export interface PageArgs {
  chan: string
  active: boolean
  mode: 'proxy' | 'direct'
  workerHook: boolean
  version: string
}

export interface OpArgs {
  lookup: { bvid: string }
  playurl: { bvid: string; cid: number; qn: number | null }
  track: { id: number; range: string | null }
  view: { bvid: string }
  dm: { oid: number; pid: number | null; segment: number }
  replyMain: { oid: number; mode: number; pagination: string | null }
  replyReply: { oid: number; root: number; pn: number; ps: number }
  subtitle: { cid: number; lang: string }
}
export type Op = keyof OpArgs

export interface RequestMessage<O extends Op = Op> {
  ns: typeof NS
  chan: string
  dir: 'req'
  id: number
  op: O
  args: OpArgs[O]
}

export interface ResponseMessage {
  ns: typeof NS
  chan: string
  dir: 'res'
  id: number
  ok: boolean
  data?: unknown
  buf?: ArrayBuffer
  error?: string
}

export interface Hello {
  scriptsInDom: number
  readyState: string
  late: { playinfo: boolean; initialState: boolean }
}

export interface RuleCounter {
  hit: number
  pass: number
  invalid: number
}

export interface PageError {
  t: number
  where: string
  message: string
}

export interface Observed {
  worker: string[]
  sharedWorker: string[]
  serviceWorker: string[]
  rtc: number
}

export interface PageDiag {
  counters: Partial<Record<RuleName, RuleCounter>>
  observed: Observed
  errors: PageError[]
}

/** F-US-3: the page's bvid after an SPA route change. */
export interface Route {
  bvid: string | null
}

export const PLAY_REASONS = ['archived', 'missing', 'nomedia', 'timeout', 'invalid', 'error'] as const
export type PlayReason = (typeof PLAY_REASONS)[number]

/** F-US-4/5/12: where the player's playurl answer came from. */
export interface Play {
  bvid: string
  cid: number
  source: 'nas' | 'bili'
  reason: PlayReason
}

/** F-US-11: the page's __INITIAL_STATE__ reports the video as gone. */
export interface Dead {
  bvid: string
  code: number
  message: string
}

type Evt<T extends string, D> = { ns: typeof NS; chan: string; dir: 'evt'; type: T; data: D }

export type EventMessage =
  | Evt<'hello', Hello>
  | Evt<'diag', PageDiag>
  | Evt<'route', Route>
  | Evt<'play', Play>
  | Evt<'dead', Dead>

type Guard<T> = (value: unknown) => value is T

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isShortText = (value: unknown, max = MAX_TEXT): value is string =>
  typeof value === 'string' && value.length <= max

const RANGE = /^bytes=\d{1,15}-(?:\d{1,15})?$/
const hasKeys = (value: Record<string, unknown>, keys: string[]): boolean =>
  Object.keys(value).sort().join() === [...keys].sort().join()

const isId = (value: unknown): value is number => isCount(value) && value > 0
const LANG = /^[A-Za-z0-9_-]{1,32}$/
const REPLY_MODES = [2, 3]

const ARGS: { [O in Op]: Guard<OpArgs[O]> } = {
  lookup: (args): args is OpArgs['lookup'] => isObject(args) && hasKeys(args, ['bvid']) && isBvid(args.bvid),
  playurl: (args): args is OpArgs['playurl'] =>
    isObject(args) &&
    hasKeys(args, ['bvid', 'cid', 'qn']) &&
    isBvid(args.bvid) &&
    isId(args.cid) &&
    (args.qn === null || isId(args.qn)),
  track: (args): args is OpArgs['track'] =>
    isObject(args) &&
    hasKeys(args, ['id', 'range']) &&
    isId(args.id) &&
    (args.range === null || (typeof args.range === 'string' && RANGE.test(args.range))),
  view: (args): args is OpArgs['view'] => isObject(args) && hasKeys(args, ['bvid']) && isBvid(args.bvid),
  dm: (args): args is OpArgs['dm'] =>
    isObject(args) &&
    hasKeys(args, ['oid', 'pid', 'segment']) &&
    isId(args.oid) &&
    (args.pid === null || isId(args.pid)) &&
    isId(args.segment),
  replyMain: (args): args is OpArgs['replyMain'] =>
    isObject(args) &&
    hasKeys(args, ['oid', 'mode', 'pagination']) &&
    isId(args.oid) &&
    REPLY_MODES.includes(args.mode as number) &&
    (args.pagination === null || isShortText(args.pagination, MAX_PAGINATION)),
  replyReply: (args): args is OpArgs['replyReply'] =>
    isObject(args) &&
    hasKeys(args, ['oid', 'root', 'pn', 'ps']) &&
    isId(args.oid) &&
    isId(args.root) &&
    isId(args.pn) &&
    isId(args.ps) &&
    (args.ps as number) <= REPLY_PS_MAX,
  subtitle: (args): args is OpArgs['subtitle'] =>
    isObject(args) && hasKeys(args, ['cid', 'lang']) && isId(args.cid) && typeof args.lang === 'string' && LANG.test(args.lang),
}

function isEnvelope(value: unknown, chan: string, dir: string): value is Record<string, unknown> {
  return isObject(value) && value.ns === NS && value.chan === chan && value.dir === dir
}

export function isOp(value: unknown): value is Op {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ARGS, value)
}

export function isRequest(value: unknown, chan: string): value is RequestMessage {
  if (!isEnvelope(value, chan, 'req') || !isCount(value.id) || !isOp(value.op)) return false
  return ARGS[value.op](value.args)
}

export function isResponse(value: unknown, chan: string): value is ResponseMessage {
  if (!isEnvelope(value, chan, 'res') || !isCount(value.id) || typeof value.ok !== 'boolean') {
    return false
  }
  return value.buf === undefined || value.buf instanceof ArrayBuffer
}

function isHello(value: unknown): value is Hello {
  return (
    isObject(value) &&
    isCount(value.scriptsInDom) &&
    isShortText(value.readyState) &&
    isObject(value.late) &&
    typeof value.late.playinfo === 'boolean' &&
    typeof value.late.initialState === 'boolean'
  )
}

function isCounter(value: unknown): value is RuleCounter {
  return isObject(value) && isCount(value.hit) && isCount(value.pass) && isCount(value.invalid)
}

const isTextList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length <= MAX_OBSERVED && value.every((v) => isShortText(v))

function isObserved(value: unknown): value is Observed {
  return (
    isObject(value) &&
    isTextList(value.worker) &&
    isTextList(value.sharedWorker) &&
    isTextList(value.serviceWorker) &&
    isCount(value.rtc)
  )
}

function isPageError(value: unknown): value is PageError {
  return isObject(value) && typeof value.t === 'number' && isShortText(value.where) && isShortText(value.message)
}

function isPageDiag(value: unknown): value is PageDiag {
  if (!isObject(value) || !isObject(value.counters) || !isObserved(value.observed)) return false
  const counters = Object.entries(value.counters)
  const known = new Set<string>(RULE_NAMES)
  return (
    counters.every(([name, counter]) => known.has(name) && isCounter(counter)) &&
    Array.isArray(value.errors) &&
    value.errors.length <= MAX_ERRORS &&
    value.errors.every(isPageError)
  )
}

function isRoute(value: unknown): value is Route {
  return isObject(value) && hasKeys(value, ['bvid']) && (value.bvid === null || isBvid(value.bvid))
}

function isPlay(value: unknown): value is Play {
  return (
    isObject(value) &&
    hasKeys(value, ['bvid', 'cid', 'source', 'reason']) &&
    isBvid(value.bvid) &&
    isId(value.cid) &&
    (value.source === 'nas' || value.source === 'bili') &&
    (PLAY_REASONS as readonly unknown[]).includes(value.reason)
  )
}

function isDead(value: unknown): value is Dead {
  return (
    isObject(value) &&
    hasKeys(value, ['bvid', 'code', 'message']) &&
    isBvid(value.bvid) &&
    typeof value.code === 'number' &&
    Number.isSafeInteger(value.code) &&
    isShortText(value.message, 100)
  )
}

const EVENTS: Record<EventMessage['type'], Guard<unknown>> = {
  hello: isHello,
  diag: isPageDiag,
  route: isRoute,
  play: isPlay,
  dead: isDead,
}

export function isEvent(value: unknown, chan: string): value is EventMessage {
  if (!isEnvelope(value, chan, 'evt') || typeof value.type !== 'string') return false
  if (!Object.prototype.hasOwnProperty.call(EVENTS, value.type)) return false
  return EVENTS[value.type as EventMessage['type']](value.data)
}

type Fill = (bytes: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>

export function newChannelId(random: Fill = (b) => crypto.getRandomValues(b)): string {
  const bytes = random(new Uint8Array(16))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export function readyEventName(chan: string): string {
  return `${NS}:ready:${chan}`
}

export function clip(text: string, max = MAX_TEXT): string {
  return text.length > max ? text.slice(0, max - 1) + '…' : text
}
