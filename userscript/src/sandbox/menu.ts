import { setBypassed, tabStore } from './bypass'
import { isActive, type Config } from './config'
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
