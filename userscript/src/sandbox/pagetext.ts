// F-US-7: the server-rendered title, description and document.title replaced with the latest
// NAS revision once lookup says archived. Text only (F-US-14).

import { RULES } from '../shared/rules'

interface TextNode {
  textContent: string | null
}

export interface TextDocument {
  title: string
  querySelector(selector: string): TextNode | null
}

function first(doc: TextDocument, selectors: readonly string[]): TextNode | null {
  for (const selector of selectors) {
    const node = doc.querySelector(selector)
    if (node) return node
  }
  return null
}

export function replacePageText(doc: TextDocument, revision: { title: string; desc: string }): void {
  if (!revision.title) return
  const title = first(doc, RULES.dom.title)
  if (title) title.textContent = revision.title
  const desc = first(doc, RULES.dom.desc)
  if (desc) desc.textContent = revision.desc
  doc.title = `${revision.title}${RULES.dom.titleSuffix}`
}

/** Applies at DOMContentLoaded and once more at load (late client renders). */
export function whenParsed(apply: () => void): void {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply, { once: true })
  else apply()
  if (document.readyState !== 'complete') window.addEventListener('load', apply, { once: true })
}
