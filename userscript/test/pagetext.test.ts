import { describe, expect, it } from 'vitest'
import { replacePageText, type TextDocument } from '../src/sandbox/pagetext'

function fakeDoc(present: string[]): TextDocument & { nodes: Record<string, { textContent: string | null }> } {
  const nodes = Object.fromEntries(present.map((s) => [s, { textContent: 'bili' }]))
  return { title: 'bili_哔哩哔哩_bilibili', nodes, querySelector: (s) => nodes[s] ?? null }
}

describe('replacePageText', () => {
  it('sets title, the first matching description node and document.title as text', () => {
    const doc = fakeDoc(['h1.video-title', '#v_desc .basic-desc-info', '#v_desc'])
    const xss = '<img src=x onerror=alert(1)>'
    replacePageText(doc, { title: `NAS ${xss}`, desc: `第一行\n${xss}` })
    expect(doc.nodes['h1.video-title']!.textContent).toBe(`NAS ${xss}`)
    expect(doc.nodes['#v_desc .basic-desc-info']!.textContent).toBe(`第一行\n${xss}`)
    expect(doc.nodes['#v_desc']!.textContent).toBe('bili')
    expect(doc.title).toBe(`NAS ${xss}_哔哩哔哩_bilibili`)
  })

  it('leaves the page alone without a revision title', () => {
    const doc = fakeDoc(['h1.video-title'])
    replacePageText(doc, { title: '', desc: 'x' })
    expect(doc.nodes['h1.video-title']!.textContent).toBe('bili')
    expect(doc.title).toBe('bili_哔哩哔哩_bilibili')
  })
})
