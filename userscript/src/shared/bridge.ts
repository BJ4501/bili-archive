// F-US-1 / F-US-14: postMessage protocol between the page hook and the sandbox.
// Every message carries the namespace and a random channel id; the sandbox only answers
// whitelisted read-only operations with validated arguments.

import { RULE_NAMES, isBvid, type RuleName } from './rules'

export const NS = 'bili-archive'
export const MAX_ERRORS = 20
const MAX_TEXT = 300
const MAX_OBSERVED = 20

export interface PageArgs {
  chan: string
  active: boolean
  workerHook: boolean
  version: string
}

export interface OpArgs {
  lookup: { bvid: string }
  track: { id: number; range: string | null }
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

export type EventMessage =
  | { ns: typeof NS; chan: string; dir: 'evt'; type: 'hello'; data: Hello }
  | { ns: typeof NS; chan: string; dir: 'evt'; type: 'diag'; data: PageDiag }

type Guard<T> = (value: unknown) => value is T

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isShortText = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MAX_TEXT

const RANGE = /^bytes=\d{1,15}-(?:\d{1,15})?$/
const hasKeys = (value: Record<string, unknown>, keys: string[]): boolean =>
  Object.keys(value).sort().join() === [...keys].sort().join()

const ARGS: { [O in Op]: Guard<OpArgs[O]> } = {
  lookup: (args): args is OpArgs['lookup'] => isObject(args) && hasKeys(args, ['bvid']) && isBvid(args.bvid),
  track: (args): args is OpArgs['track'] =>
    isObject(args) &&
    hasKeys(args, ['id', 'range']) &&
    isCount(args.id) &&
    args.id > 0 &&
    (args.range === null || (typeof args.range === 'string' && RANGE.test(args.range))),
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
  Array.isArray(value) && value.length <= MAX_OBSERVED && value.every(isShortText)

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

export function isEvent(value: unknown, chan: string): value is EventMessage {
  if (!isEnvelope(value, chan, 'evt')) return false
  if (value.type === 'hello') return isHello(value.data)
  if (value.type === 'diag') return isPageDiag(value.data)
  return false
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
