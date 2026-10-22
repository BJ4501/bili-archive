// F-US-1: run the page hook as an independent inline <script> in the page context. The page
// script fires a synchronous ready event; no event means it did not run (e.g. blocked by CSP).

import { readyEventName, type PageArgs } from '../shared/bridge'

export function pageScript(source: string, args: PageArgs): string {
  return `(function(){\n${source}\n;__baPage.main(${JSON.stringify(args)});\n})();`
}

export function injectPage(source: string, args: PageArgs): boolean {
  let ready = false
  const name = readyEventName(args.chan)
  const onReady = () => {
    ready = true
  }
  document.addEventListener(name, onReady, { once: true })
  const script = document.createElement('script')
  script.textContent = pageScript(source, args)
  const parent = document.head || document.documentElement || document
  try {
    parent.appendChild(script)
  } finally {
    script.remove()
    document.removeEventListener(name, onReady)
  }
  return ready
}
