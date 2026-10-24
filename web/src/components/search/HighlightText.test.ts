import { describe, expect, it } from 'vitest'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { Highlight } from '../../api/types'
import HighlightText from './HighlightText.vue'

async function render(content: string, highlights: Highlight[]): Promise<string> {
  const html = await renderToString(createSSRApp({ render: () => h(HighlightText, { content, highlights }) }))
  return html.replaceAll(/<!--[^>]*-->/g, '')
}

describe('HighlightText', () => {
  it('wraps highlighted spans in mark', async () => {
    expect(await render('🌈彩虹桥', [[1, 3]])).toBe('<span class="highlight-text">🌈<mark>彩虹</mark>桥</span>')
  })

  it('shows markup in the content as the original text', async () => {
    const xss = '<img src=x onerror=window.__xss=1>'
    const html = await render(`注入弹幕${xss}`, [[2, 4]])
    expect(html).not.toContain('<img')
    expect(html).toBe(
      '<span class="highlight-text">注入<mark>弹幕</mark>&lt;img src=x onerror=window.__xss=1&gt;</span>',
    )
  })
})
