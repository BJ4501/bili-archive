import type { Config } from './config'
import { buildDiagnostics } from './diagnostics'
import type { SandboxState } from './state'
import type { Ui } from './ui'

export function registerMenu(state: SandboxState, config: Config, ui: Ui): void {
  GM_registerMenuCommand('设置', ui.settings)
  GM_registerMenuCommand('复制诊断信息', () => {
    const text = buildDiagnostics(state, config, location.href, navigator.userAgent)
    navigator.clipboard?.writeText(text).catch(() => undefined)
    ui.text('诊断信息', text, '已尝试复制到剪贴板；如未成功请手动全选复制。不含 Token。')
  })
}
