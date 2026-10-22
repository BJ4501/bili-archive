import { h, setText } from './dom'
import type { StatusView } from './status'

export interface Badge {
  update(view: StatusView): void
}

export function createBadge(root: ShadowRoot, onClick: () => void): Badge {
  const label = h('span', { class: 'label' })
  const warn = h('span', { class: 'warn', hidden: true })
  const el = h('div', { class: 'badge', role: 'status', 'data-testid': 'ba-badge' }, h('span', {}, 'Bili-Archive'), label, warn)
  el.addEventListener('click', onClick)
  root.append(el)
  return {
    update(view) {
      el.dataset.source = view.source
      el.dataset.warn = view.warnings.length ? 'true' : 'false'
      el.title = view.title
      setText(label, view.label)
      setText(warn, view.warnings.join('；'))
      warn.hidden = view.warnings.length === 0
    },
  }
}
