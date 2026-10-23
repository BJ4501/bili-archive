// F-US-3: the page's bvid, re-identified when the SPA changes the URL.

import { bvidFromLocation } from '../shared/rules'

export class Identity {
  bvid: string | null

  constructor(private readonly onChange: (bvid: string | null) => void) {
    this.bvid = bvidFromLocation(location.href)
  }

  watch(): void {
    const check = () => this.check()
    for (const name of ['pushState', 'replaceState'] as const) {
      const original = history[name]
      history[name] = function (this: History, ...args: Parameters<History['pushState']>) {
        const result = original.apply(this, args)
        check()
        return result
      }
    }
    window.addEventListener('popstate', check)
  }

  check(): void {
    const bvid = bvidFromLocation(location.href)
    if (bvid === this.bvid) return
    this.bvid = bvid
    this.onChange(bvid)
  }
}
