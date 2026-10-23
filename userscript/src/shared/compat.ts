// F-US-7/9/10 / §2.8: structure checks of the NAS compat answers before they reach the page
// (a failed check means pass-through), and the /x/player/wbi/v2 subtitle list rebuilt from lookup.

import { RULES } from './rules'

type Json = Record<string, unknown>
export type Check = { ok: true; data: Json } | { ok: false; reason: string }

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
const isId = (value: unknown): boolean => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const ok = (data: Json): Check => ({ ok: true, data })
const fail = (reason: string): Check => ({ ok: false, reason })

export function checkView(data: unknown, bvid: string): Check {
  if (!isObject(data)) return fail('view data is not an object')
  if (data.bvid !== bvid || !isId(data.aid)) return fail('view bvid/aid')
  if (typeof data.title !== 'string' || typeof data.desc !== 'string') return fail('view title/desc')
  if (!isId(data.cid) || !Array.isArray(data.pages) || !data.pages.every((p) => isObject(p) && isId(p.cid))) {
    return fail('view cid/pages')
  }
  return ok(data)
}

export function checkReplyMain(data: unknown): Check {
  if (!isObject(data)) return fail('reply data is not an object')
  const cursor = data.cursor
  if (!isObject(cursor) || typeof cursor.is_end !== 'boolean' || typeof cursor.all_count !== 'number') {
    return fail('reply cursor')
  }
  if (!Array.isArray(data.replies) || !data.replies.every(isObject)) return fail('reply replies')
  if (data.top_replies != null && !Array.isArray(data.top_replies)) return fail('reply top_replies')
  return ok(data)
}

export function checkReplyReply(data: unknown): Check {
  if (!isObject(data)) return fail('reply data is not an object')
  if (!isObject(data.page) || typeof data.page.count !== 'number') return fail('reply page')
  if (!Array.isArray(data.replies) || !data.replies.every(isObject)) return fail('reply replies')
  return ok(data)
}

export function checkBcc(data: unknown): Check {
  if (!isObject(data) || !Array.isArray(data.body)) return fail('subtitle body')
  const lineOk = (l: unknown) => isObject(l) && typeof l.from === 'number' && typeof l.to === 'number' && typeof l.content === 'string'
  return data.body.every(lineOk) ? ok(data) : fail('subtitle line')
}

export interface SubtitleLang {
  lan: string
  lan_doc: string
}

export function subtitleUrl(cid: number, lan: string): string {
  return `${RULES.placeholder.origin}/subtitle/${cid}/${encodeURIComponent(lan)}.json`
}

/** F-US-10: the `subtitle.subtitles[]` entries of /x/player/wbi/v2 for an archived cid. */
export function subtitleEntries(cid: number, langs: SubtitleLang[]): Json[] {
  return langs.map((lang, n) => {
    const id = cid * 100 + n + 1
    const ai = lang.lan.startsWith(RULES.subtitle.aiPrefix)
    return {
      id,
      id_str: String(id),
      lan: lang.lan,
      lan_doc: lang.lan_doc,
      is_lock: false,
      subtitle_url: subtitleUrl(cid, lang.lan),
      type: ai ? 1 : 0,
      ai_type: 0,
      ai_status: ai ? 2 : 0,
    }
  })
}

/** Replaces the subtitle list of a /x/player/wbi/v2 envelope; a failed original gets a minimal one. */
export function rewritePlayerV2(original: unknown, ids: { aid: number; bvid: string; cid: number }, entries: Json[]): Json {
  const [outer, inner] = RULES.subtitle.path
  const envelope = isObject(original) && original.code === 0 && isObject(original.data) ? structuredClone(original) : null
  const data = (envelope?.data as Json | undefined) ?? { aid: ids.aid, bvid: ids.bvid, cid: ids.cid }
  const subtitle = isObject(data[outer]) ? data[outer] : { allow_submit: false, lan: '', lan_doc: '' }
  data[outer] = { ...subtitle, [inner]: entries }
  return envelope ?? { code: 0, message: '0', ttl: 1, data }
}
