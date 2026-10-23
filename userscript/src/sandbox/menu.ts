import { setBypassed, tabStore } from './bypass'
import { isActive, type Config } from './config'
import { enqueue } from './enqueue'
import type { NasClient } from './nas'
import { buildDiagnostics } from './diagnostics'
import type { SandboxState } from './state'
import type { Ui } from './ui'

function switchSource(state: SandboxState, ui: Ui, bypass: boolean): void {
  if (!state.bvid) return ui.toast('本页不是可识别的视频页', 'error')
  setBypassed(tabStore(), state.bvid, bypass)
  location.reload()
}

export function registerMenu(state: SandboxState, config: Config, ui: Ui): void {
  GM_registerMenuCommand('设置', ui.settings)
  if (isActive(config)) {
    if (state.bypass) GM_registerMenuCommand('本页恢复 NAS 接管', () => switchSource(state, ui, false))
    else GM_registerMenuCommand('本页使用 B 站源', () => switchSource(state, ui, true))
  }
  GM_registerMenuCommand('复制诊断信息', () => {
    const text = buildDiagnostics(state, config, location.href, navigator.userAgent)
    navigator.clipboard?.writeText(text).catch(() => undefined)
    ui.text('诊断信息', text, '已尝试复制到剪贴板；如未成功请手动全选复制。不含 Token。')
  })
}

/** Registered once, the first time lookup says the page's video is not archived. */
export function enqueueMenu(state: SandboxState, nas: NasClient, ui: Ui): () => void {
  let registered = false
  return () => {
    if (registered) return
    registered = true
    GM_registerMenuCommand('加入下载', () => {
      const bvid = state.bvid
      if (!bvid || state.lookup?.state !== 'missing') return ui.toast('本页视频已收录或不是可识别的视频页', 'error')
      void enqueue(nas, bvid).then((outcome) => ui.toast(outcome.text, outcome.ok ? 'ok' : 'error'))
    })
  }
}
