import { MAX_ERRORS, clip, type Observed, type PageDiag, type RuleCounter } from '../shared/bridge'
import type { RuleName } from '../shared/rules'

const FLUSH_DELAY_MS = 300
const MAX_OBSERVED = 20

export type ObservedKind = Exclude<keyof Observed, 'rtc'>

export class Diagnostics {
  private readonly counters: Partial<Record<RuleName, RuleCounter>> = {}
  private readonly observed: Observed = { worker: [], sharedWorker: [], serviceWorker: [], rtc: 0 }
  private readonly errors: PageDiag['errors'] = []
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly flush: (diag: PageDiag) => void) {}

  count(rule: RuleName, field: keyof RuleCounter): void {
    const counter = (this.counters[rule] ??= { hit: 0, pass: 0, invalid: 0 })
    counter[field] += 1
    this.schedule()
  }

  observe(kind: ObservedKind, url: string): void {
    const list = this.observed[kind]
    if (list.length < MAX_OBSERVED) list.push(clip(url))
    this.schedule()
  }

  observeRtc(): void {
    this.observed.rtc += 1
    this.schedule()
  }

  error(where: string, error: unknown): void {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    this.errors.push({ t: Math.round(performance.now()), where: clip(where), message: clip(message) })
    if (this.errors.length > MAX_ERRORS) this.errors.splice(0, this.errors.length - MAX_ERRORS)
    this.schedule()
  }

  snapshot(): PageDiag {
    return structuredClone({ counters: this.counters, observed: this.observed, errors: this.errors })
  }

  private schedule(): void {
    if (this.timer !== null) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.flush(this.snapshot())
    }, FLUSH_DELAY_MS)
  }
}
