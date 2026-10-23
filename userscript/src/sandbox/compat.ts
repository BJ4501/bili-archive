// F-US-5: /compat/playurl fetched in the sandbox and checked before the page gets it.

import { checkPlayurl, directUrl, proxyUrl } from '../shared/playurl'
import type { Config } from './config'
import type { NasClient } from './nas'

export type PlayurlReply =
  | { state: 'ok'; data: Record<string, unknown> }
  | { state: 'missing' }
  | { state: 'invalid'; reason: string }

export async function compatPlayurl(
  nas: NasClient,
  config: Pick<Config, 'baseUrl' | 'mode'>,
  args: { bvid: string; cid: number; qn: number | null },
): Promise<PlayurlReply> {
  const params: Record<string, string | number> = { bvid: args.bvid, cid: args.cid, mode: config.mode }
  if (args.qn !== null) params.qn = args.qn
  const envelope = await nas.json<unknown>('/compat/playurl', params)
  if (!envelope) return { state: 'missing' }
  const check = checkPlayurl(envelope.data, config.mode === 'proxy' ? proxyUrl : directUrl(config.baseUrl))
  return check.ok ? { state: 'ok', data: check.data } : { state: 'invalid', reason: check.reason }
}
