// F-US-11: top banner on a dead video page, with "在 NAS 播放器中打开" when NAS has the video.

import type { DeadPage } from '../state'
import { h, setText } from './dom'

export const OPEN_LABEL = '在 NAS 播放器中打开'

export interface DeadView {
  bvid: string
  text: string
  link: string | null
}

export function watchUrl(baseUrl: string, bvid: string): string {
  return `${baseUrl}/watch/${encodeURIComponent(bvid)}`
}

export function deadView(dead: DeadPage, baseUrl: string): DeadView {
  const { bvid, lookup } = dead
  const prefix = '此视频在 B 站已失效'
  switch (lookup.state) {
    case 'pending':
      return { bvid, text: `${prefix}（${bvid}），正在查询 NAS…`, link: null }
    case 'archived':
      return { bvid, text: `${prefix}，NAS 已收录：${lookup.data.title}（${bvid}）`, link: watchUrl(baseUrl, bvid) }
    case 'missing':
      return { bvid, text: `${prefix}，NAS 未收录（${bvid}）`, link: null }
    case 'error':
      return { bvid, text: `${prefix}（${bvid}），NAS 查询失败：${lookup.message}`, link: null }
  }
}

export interface DeadBanner {
  update(view: DeadView | null): void
}

export function createDeadBanner(root: ShadowRoot): DeadBanner {
  const text = h('span', { class: 'text' })
  const link = h('a', { target: '_blank', rel: 'noopener noreferrer', hidden: true }, OPEN_LABEL)
  const close = h('button', { type: 'button', 'aria-label': '关闭' }, '×')
  const el = h('div', { class: 'dead', role: 'alert', 'data-testid': 'ba-dead', hidden: true }, text, link, close)
  let dismissed: string | null = null
  let shown: string | null = null
  close.addEventListener('click', () => {
    dismissed = shown
    el.hidden = true
  })
  root.append(el)
  return {
    update(view) {
      shown = view?.bvid ?? null
      el.hidden = !view || view.bvid === dismissed
      if (!view) return
      el.dataset.bvid = view.bvid
      setText(text, view.text)
      link.hidden = !view.link
      if (view.link) link.href = view.link
      else link.removeAttribute('href')
    },
  }
}
