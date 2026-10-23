// F-US-13: every URL pattern and field mapping the script depends on lives here.
// When bilibili changes its frontend, update this object and bump `version`.

import { aidToBvid } from './bvid'

const BVID = 'BV1[1-9A-HJ-NP-Za-km-z]{9}'
const API = 'https:\\/\\/api\\.bilibili\\.com'
const END = '(?:\\?|$)'
const ORIGIN = 'https://www.bilibili.com'

export const RULES = {
  version: '2026.10.23-2',
  matches: ['https://www.bilibili.com/video/*', 'https://www.bilibili.com/list/*', 'https://www.bilibili.com/404*'],
  bvid: new RegExp(`^${BVID}$`),
  page: {
    video: new RegExp(`^/video/(${BVID})(?:[/?#]|$)`),
    videoAv: /^\/video\/av(\d{1,16})(?:[/?#]|$)/i,
    list: /^\/list\//,
    listParam: 'bvid',
  },
  api: {
    playurl: new RegExp(`^${API}\\/x\\/player\\/(?:wbi\\/)?playurl${END}`),
    view: new RegExp(`^${API}\\/x\\/web-interface\\/(?:wbi\\/)?view${END}`),
    playerV2: new RegExp(`^${API}\\/x\\/player\\/wbi\\/v2${END}`),
    dmSeg: new RegExp(`^${API}\\/x\\/v2\\/dm\\/(?:wbi\\/)?web\\/seg\\.so${END}`),
    replyMain: new RegExp(`^${API}\\/x\\/v2\\/reply\\/wbi\\/main${END}`),
    replyReply: new RegExp(`^${API}\\/x\\/v2\\/reply\\/reply${END}`),
  },
  placeholder: {
    origin: 'https://bili-archive.invalid',
    track: /^https:\/\/bili-archive\.invalid\/track\/(\d+)(?:[?#]|$)/,
    subtitle: /^https:\/\/bili-archive\.invalid\/subtitle\/(\d+)\/([A-Za-z0-9_-]+)\.json(?:[?#]|$)/,
  },
  initVars: {
    playinfo: '__playinfo__',
    initialState: '__INITIAL_STATE__',
  },
  initialState: {
    bvid: [['bvid'], ['videoData', 'bvid']],
    cid: [['videoData', 'cid'], ['cid']],
  },
  // F-US-11: not verified live (PRD §9). Assumed: the video page renders __INITIAL_STATE__.error
  // with a non-zero code, optionally followed by a client-side jump to a landing page.
  dead: {
    errorPath: ['error'],
    landing: /^\/404(?:\.html)?\/?$/,
    bvidInText: new RegExp(BVID),
    markTtlMs: 60_000,
  },
  dom: {
    title: ['h1.video-title'],
    desc: ['#v_desc .desc-info-text', '#v_desc .basic-desc-info', '#v_desc'],
    titleSuffix: '_哔哩哔哩_bilibili',
  },
  subtitle: {
    path: ['subtitle', 'subtitles'],
    aiPrefix: 'ai-',
  },
  playurl: {
    urlFields: [
      ['baseUrl', 'base_url'],
      ['backupUrl', 'backup_url'],
    ],
    segmentBaseFields: ['SegmentBase', 'segment_base'],
  },
} as const

export type ApiRule = keyof typeof RULES.api
export type PlaceholderRule = 'track' | 'subtitle'
export type RuleName = ApiRule | PlaceholderRule

export const RULE_NAMES: readonly RuleName[] = [
  ...(Object.keys(RULES.api) as ApiRule[]),
  'track',
  'subtitle',
]

function at(value: unknown, path: readonly string[]): unknown {
  let current = value
  for (const key of path) {
    if (typeof current !== 'object' || current === null) return undefined
    current = (current as Record<string, unknown>)[key]
  }
  return current
}

/** F-US-4: bvid and cid of the server-rendered video, read from __INITIAL_STATE__ only. */
export function readInitialState(state: unknown): { bvid: string | null; cid: number | null } {
  const bvid = RULES.initialState.bvid.map((p) => at(state, p)).find(isBvid) ?? null
  const cid = RULES.initialState.cid.map((p) => at(state, p)).find((v) => Number.isSafeInteger(v) && (v as number) > 0)
  return { bvid, cid: (cid as number | undefined) ?? null }
}

export interface DeadState {
  code: number
  message: string
}

/** F-US-11: the error a server-rendered page reports for a deleted/hidden video, if any. */
export function readDeadState(state: unknown): DeadState | null {
  const error = at(state, RULES.dead.errorPath)
  if (typeof error !== 'object' || error === null) return null
  const { code, message } = error as { code?: unknown; message?: unknown }
  if (typeof code !== 'number' || !Number.isSafeInteger(code) || code === 0) return null
  return { code, message: typeof message === 'string' ? message.slice(0, 100) : '' }
}

export function isLandingPage(href: string): boolean {
  const url = new URL(href)
  return url.origin === ORIGIN && RULES.dead.landing.test(url.pathname)
}

/** F-US-11 server-side jump: a bvid in the landing URL's parameters. */
export function bvidFromLandingUrl(href: string): string | null {
  for (const value of new URL(href).searchParams.values()) {
    const found = RULES.dead.bvidInText.exec(value)?.[0]
    if (found && isBvid(found)) return found
  }
  return null
}

/** F-US-11 server-side jump: the bvid of a bilibili video page in document.referrer. */
export function bvidFromReferrer(referrer: string): string | null {
  try {
    return new URL(referrer).origin === ORIGIN ? bvidFromLocation(referrer) : null
  } catch {
    return null
  }
}

export function isBvid(value: unknown): value is string {
  return typeof value === 'string' && RULES.bvid.test(value)
}

export function classifyUrl(url: string): RuleName | null {
  for (const name of Object.keys(RULES.api) as ApiRule[]) {
    if (RULES.api[name].test(url)) return name
  }
  if (RULES.placeholder.track.test(url)) return 'track'
  if (RULES.placeholder.subtitle.test(url)) return 'subtitle'
  return null
}

export function bvidFromLocation(href: string): string | null {
  const url = new URL(href)
  const video = RULES.page.video.exec(url.pathname)
  if (video) return video[1] ?? null
  const av = RULES.page.videoAv.exec(url.pathname)
  if (av) return aidToBvid(av[1] ?? '')
  if (RULES.page.list.test(url.pathname)) {
    const bvid = url.searchParams.get(RULES.page.listParam)
    return isBvid(bvid) ? bvid : null
  }
  return null
}
