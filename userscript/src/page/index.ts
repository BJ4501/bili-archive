// Page-context entry (F-US-1): injected by the sandbox as an inline <script>, no GM API here.

import { readyEventName, type PageArgs } from '../shared/bridge'
import { RULES, readInitialState } from '../shared/rules'
import type { PlayurlReply } from '../sandbox/compat'
import type { LookupResult } from '../sandbox/lookup'
import { archiveHandlers } from './archive'
import { openChannel, type Channel } from './channel'
import { watchDead } from './dead'
import { Diagnostics } from './diag'
import { hookFetch, hookXhr, type Handlers } from './net'
import { observeWorkers } from './observe'
import { PlayinfoStash, trapPlayinfo } from './playinfo'
import { PageLookups, playurlHandler } from './playurl'
import { Identity } from './route'
import { trackHandler } from './track'
import { workerFactory } from './worker'

const PLAYURL_TIMEOUT_MS = 30_000
const own = (name: string): boolean => Object.prototype.hasOwnProperty.call(window, name)
const isState = (value: unknown): value is { state: string } =>
  typeof value === 'object' && value !== null && typeof (value as { state?: unknown }).state === 'string'

function pageLookups(channel: Channel): PageLookups {
  return new PageLookups(async (bvid, timeoutMs) => {
    const res = await channel.request('lookup', { bvid }, timeoutMs)
    if (res.ok && isState(res.data)) return res.data as LookupResult
    return { state: 'error', message: res.error ?? 'bad lookup reply' }
  })
}

function handlers(args: PageArgs, channel: Channel, diag: Diagnostics, identity: Identity, stash: PlayinfoStash): Handlers {
  const lookups = pageLookups(channel)
  const fetchOriginal = window.fetch.bind(window)
  if (identity.bvid) void lookups.get(identity.bvid)
  identity.listen((bvid) => bvid && void lookups.get(bvid))
  return {
    ...archiveHandlers({
      lookups,
      currentBvid: () => identity.bvid,
      request: (op, opArgs, timeoutMs) => channel.request(op, opArgs, timeoutMs),
      original: (url) => fetchOriginal(url, { credentials: 'include' }).then((r) => r.json() as Promise<unknown>),
      counter: diag,
    }),
    playurl: playurlHandler({
      lookups,
      playurl: async (args) => {
        const res = await channel.request('playurl', args, PLAYURL_TIMEOUT_MS)
        return res.ok && isState(res.data) ? (res.data as PlayurlReply) : null
      },
      initial: () => readInitialState((window as unknown as Record<string, unknown>)[RULES.initVars.initialState]),
      stash,
      currentBvid: () => identity.bvid,
      report: (play) => channel.emit('play', play),
      counter: diag,
    }),
    ...(args.mode === 'proxy' ? { track: trackHandler(channel, diag) } : {}),
  }
}

export function main(args: PageArgs): void {
  const channel = openChannel(args.chan)
  const diag = new Diagnostics((data) => channel.emit('diag', data))
  document.dispatchEvent(new Event(readyEventName(args.chan)))
  channel.emit('hello', {
    scriptsInDom: document.scripts.length,
    readyState: document.readyState,
    late: { playinfo: own(RULES.initVars.playinfo), initialState: own(RULES.initVars.initialState) },
  })
  if (!args.active) return
  let stash = new PlayinfoStash(false)
  try {
    stash = trapPlayinfo()
  } catch (error) {
    diag.error('playinfo', error)
  }
  const identity = new Identity()
  identity.listen((bvid) => channel.emit('route', { bvid }))
  const taken = handlers(args, channel, diag, identity, stash)
  const steps: [string, () => void][] = [
    ['dead', () => watchDead(window, () => identity.bvid, (dead) => channel.emit('dead', dead))],
    ['fetch', () => hookFetch(diag, taken)],
    ['xhr', () => hookXhr(diag, taken)],
    ['observe', () => observeWorkers(diag, taken.track && args.workerHook ? workerFactory(__WORKER_SOURCE__, taken.track, diag) : undefined)],
    ['route', () => identity.watch()],
  ]
  for (const [where, step] of steps) {
    try {
      step()
    } catch (error) {
      diag.error(where, error)
    }
  }
}
