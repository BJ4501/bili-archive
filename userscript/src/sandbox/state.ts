import { MAX_ERRORS, clip, type EventMessage, type Hello, type PageDiag, type PageError, type Play } from '../shared/bridge'
import type { RuleName } from '../shared/rules'
import type { DeadSource } from './dead'
import type { LookupResult } from './lookup'

export interface StartInfo {
  scriptsInDom: number
  readyState: string
}

export type LookupState = LookupResult | { state: 'pending' } | null

/** F-US-11: the dead video this page (video page or landing page) is about. */
export interface DeadPage {
  bvid: string
  source: DeadSource
  code: number | null
  lookup: Exclude<LookupState, null>
}

export class SandboxState {
  readonly start: StartInfo
  injected: boolean | null = null
  hello: Hello | null = null
  pageDiag: PageDiag | null = null
  bvid: string | null = null
  bypass = false
  lookup: LookupState = null
  play: Play | null = null
  dead: DeadPage | null = null
  readonly invalidRules = new Set<RuleName>()
  readonly errors: PageError[] = []
  private readonly secrets: string[] = []
  private readonly listeners = new Set<() => void>()

  constructor(start: StartInfo) {
    this.start = start
  }

  hide(secret: string): void {
    if (secret) this.secrets.push(secret)
  }

  redact(text: string): string {
    return this.secrets.reduce((out, secret) => out.split(secret).join('***'), text)
  }

  onChange(listener: () => void): void {
    this.listeners.add(listener)
  }

  changed(): void {
    for (const listener of this.listeners) listener()
  }

  error(where: string, error: unknown): void {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    this.errors.push({ t: Math.round(performance.now()), where: clip(where), message: clip(this.redact(message)) })
    if (this.errors.length > MAX_ERRORS) this.errors.splice(0, this.errors.length - MAX_ERRORS)
    this.changed()
  }

  /** §2.8: a NAS response failed its structure check; the request was passed through. */
  invalid(rule: RuleName, reason: string): void {
    this.invalidRules.add(rule)
    this.error(`invalid:${rule}`, reason)
  }

  pageEvent(event: Exclude<EventMessage, { type: 'route' | 'dead' }>): void {
    if (event.type === 'hello') this.hello = event.data
    else if (event.type === 'diag') this.pageDiag = event.data
    else this.play = event.data
    this.changed()
  }

  late(): boolean {
    return !!this.hello && (this.hello.late.playinfo || this.hello.late.initialState)
  }
}
