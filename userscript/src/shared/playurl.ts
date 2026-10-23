// F-US-5 / §2.8: structure check of /compat/playurl data before it reaches the player. A failed
// check means the request is passed through and the badge warns.

import { RULES } from './rules'

type Json = Record<string, unknown>
export type Check = { ok: true; data: Json } | { ok: false; reason: string }

const RANGE = /^\d+-\d+$/
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
const isInt = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value)
const isText = (value: unknown): value is string => typeof value === 'string'

function trackError(track: unknown, url: (value: string) => boolean): string | null {
  if (!isObject(track)) return 'track is not an object'
  if (!isInt(track.id)) return 'track id'
  if (!isText(track.codecs) || !isText(track.mimeType ?? track.mime_type)) return 'track codecs/mimeType'
  for (const [camel, snake] of RULES.playurl.urlFields) {
    const a = track[camel]
    const b = track[snake]
    const urls = [a, b].flat()
    if (!urls.every((u) => isText(u) && url(u))) return `track ${camel}/${snake}`
  }
  const [camelBase, snakeBase] = RULES.playurl.segmentBaseFields
  const camel = track[camelBase]
  const snake = track[snakeBase]
  if (!isObject(camel) || !isObject(snake)) return 'track SegmentBase/segment_base'
  const ranges = [camel.Initialization, camel.indexRange, snake.initialization, snake.index_range]
  if (!ranges.every((r) => isText(r) && RANGE.test(r))) return 'track segment ranges'
  return null
}

function tracksOf(dash: Json): unknown[] | string {
  if (!Array.isArray(dash.video) || dash.video.length === 0) return 'dash.video empty'
  if (dash.audio !== null && dash.audio !== undefined && !Array.isArray(dash.audio)) return 'dash.audio'
  const extra: unknown[] = []
  if (isObject(dash.dolby) && Array.isArray(dash.dolby.audio)) extra.push(...dash.dolby.audio)
  if (isObject(dash.flac) && dash.flac.audio) extra.push(dash.flac.audio)
  return [...dash.video, ...((dash.audio as unknown[] | null | undefined) ?? []), ...extra]
}

/** `url` decides whether a media URL is acceptable for the configured mode. */
export function checkPlayurl(data: unknown, url: (value: string) => boolean): Check {
  if (!isObject(data) || !isObject(data.dash)) return { ok: false, reason: 'no dash' }
  const tracks = tracksOf(data.dash)
  if (typeof tracks === 'string') return { ok: false, reason: tracks }
  for (const track of tracks) {
    const error = trackError(track, url)
    if (error) return { ok: false, reason: error }
  }
  const accept = data.accept_quality
  if (!Array.isArray(accept) || accept.length === 0 || !accept.every(isInt)) return { ok: false, reason: 'accept_quality' }
  if (!isInt(data.quality) || !accept.includes(data.quality)) return { ok: false, reason: 'quality' }
  const formats = data.support_formats
  if (!Array.isArray(formats) || !formats.every((f) => isObject(f) && isInt(f.quality) && accept.includes(f.quality))) {
    return { ok: false, reason: 'support_formats' }
  }
  const copy = structuredClone(data)
  const dash = copy.dash as Json
  delete copy.durl
  delete copy.durls
  dash.dolby ??= null
  dash.flac ??= null
  return { ok: true, data: copy }
}

export function proxyUrl(value: string): boolean {
  return RULES.placeholder.track.test(value)
}

export function directUrl(base: string): (value: string) => boolean {
  const prefix = `${base}/media/track/`
  return (value) => value.startsWith(prefix)
}
