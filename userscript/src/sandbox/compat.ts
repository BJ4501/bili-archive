// F-US-5/7/8/9/10/12: /compat/* fetched in the sandbox and checked before the page gets it.

import type { OpArgs } from '../shared/bridge'
import { checkBcc, checkReplyMain, checkReplyReply, checkView, type Check } from '../shared/compat'
import { checkPlayurl, directUrl, proxyUrl } from '../shared/playurl'
import type { Config } from './config'
import type { NasClient } from './nas'

export type CompatReply =
  | { state: 'ok'; data: Record<string, unknown> }
  | { state: 'missing' }
  | { state: 'invalid'; reason: string }
export type PlayurlReply = CompatReply

type Nas = Pick<NasClient, 'json' | 'raw' | 'binary'>
type Params = Record<string, string | number>

function checked(value: unknown, check: (data: unknown) => Check): CompatReply {
  if (value === null) return { state: 'missing' }
  const result = check(value)
  return result.ok ? { state: 'ok', data: result.data } : { state: 'invalid', reason: result.reason }
}

async function envelopeData(nas: Nas, path: string, params: Params, check: (data: unknown) => Check): Promise<CompatReply> {
  const envelope = await nas.json<unknown>(path, params)
  return checked(envelope && envelope.data, check)
}

export async function compatPlayurl(
  nas: Nas,
  config: Pick<Config, 'baseUrl' | 'mode'>,
  args: OpArgs['playurl'],
): Promise<PlayurlReply> {
  const params: Params = { bvid: args.bvid, cid: args.cid, mode: config.mode }
  if (args.qn !== null) params.qn = args.qn
  const url = config.mode === 'proxy' ? proxyUrl : directUrl(config.baseUrl)
  return envelopeData(nas, '/compat/playurl', params, (data) => checkPlayurl(data, url))
}

export function compatView(nas: Nas, { bvid }: OpArgs['view']): Promise<CompatReply> {
  return envelopeData(nas, '/compat/view', { bvid }, (data) => checkView(data, bvid))
}

export function compatReplyMain(nas: Nas, args: OpArgs['replyMain']): Promise<CompatReply> {
  const params: Params = { oid: args.oid, mode: args.mode }
  if (args.pagination !== null) params.pagination_str = args.pagination
  return envelopeData(nas, '/compat/reply/main', params, checkReplyMain)
}

export function compatReplyReply(nas: Nas, args: OpArgs['replyReply']): Promise<CompatReply> {
  return envelopeData(nas, '/compat/reply/reply', { ...args }, checkReplyReply)
}

export async function compatSubtitle(nas: Nas, { cid, lang }: OpArgs['subtitle']): Promise<CompatReply> {
  return checked(await nas.raw(`/compat/subtitle/${cid}/${encodeURIComponent(lang)}.json`), checkBcc)
}

export type DmReply = { state: 'ok'; status: 200 | 304; buf: ArrayBuffer } | { state: 'missing' }

export async function compatDm(nas: Nas, args: OpArgs['dm']): Promise<DmReply> {
  const params: Params = { oid: args.oid, segment_index: args.segment }
  if (args.pid !== null) params.pid = args.pid
  const result = await nas.binary('/compat/dm/seg.so', params)
  return result ? { state: 'ok', ...result } : { state: 'missing' }
}
