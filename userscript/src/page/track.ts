// F-US-6 proxy mode: answer player requests for https://bili-archive.invalid/track/{id} with
// bytes the sandbox fetched through GM_xmlhttpRequest (Range forwarded, 206 built there).

import { parseRange } from '../shared/range'
import { RULES } from '../shared/rules'
import type { Channel } from './channel'
import type { Counter, Handler } from './net'

const TRACK_TIMEOUT_MS = 60_000

export class TrackError extends Error {
  override readonly name = 'TrackError'
}

const isHeaders = (value: unknown): value is Record<string, string> =>
  typeof value === 'object' &&
  value !== null &&
  Object.values(value).every((v) => typeof v === 'string')

export function trackHandler(channel: Pick<Channel, 'request'>, counter: Counter): Handler {
  return async (request) => {
    const id = Number(RULES.placeholder.track.exec(request.url)?.[1])
    if (request.range !== null && !parseRange(request.range)) {
      counter.count('track', 'invalid')
      throw new TrackError(`unsupported Range ${request.range}`)
    }
    const res = await channel.request('track', { id, range: request.range }, TRACK_TIMEOUT_MS)
    const data = res.data as { status?: unknown; headers?: unknown } | undefined
    if (!res.ok || !res.buf || typeof data?.status !== 'number' || !isHeaders(data.headers)) {
      throw new TrackError(res.error ?? 'bad track reply')
    }
    return { status: data.status, headers: data.headers, body: res.buf }
  }
}
