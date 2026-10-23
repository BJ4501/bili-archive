import { isConfigured, type Config } from '../config'
import type { SandboxState } from '../state'
import { dismissNotice, noticeDismissed, saveConfig } from '../store'
import { createBadge } from './badge'
import { createDeadBanner, deadView } from './dead'
import { mountRoot } from './dom'
import { openSettings, openText, showInstallNotice, showToast } from './panel'
import { statusView } from './status'

export interface Ui {
  settings(): void
  text(title: string, text: string, note: string): void
  toast(text: string, kind?: 'ok' | 'error'): void
}

export function startUi(state: SandboxState, config: Config): Ui {
  const root = mountRoot()
  let current = config
  const settings = () =>
    void root.then((r) =>
      openSettings(r, current, (next) => {
        current = next
        saveConfig(next)
      }),
    )
  void root.then((r) => {
    const badge = createBadge(r, settings)
    const banner = createDeadBanner(r)
    const render = () => {
      banner.update(state.dead && deadView(state.dead, config.baseUrl))
      badge.update(
        statusView({
          configured: isConfigured(config),
          takeover: config.takeover,
          bvid: state.bvid,
          bypass: state.bypass,
          lookup: state.lookup,
          play: state.play,
          invalid: state.invalidRules.size > 0,
          injected: state.injected,
          late: state.late(),
          scriptsInDom: state.start.scriptsInDom,
        }),
      )
    }
    state.onChange(render)
    render()
    if (!noticeDismissed()) showInstallNotice(r, settings, dismissNotice)
  })
  return {
    settings,
    text: (title, text, note) => void root.then((r) => openText(r, title, text, note)),
    toast: (text, kind) => void root.then((r) => showToast(r, text, kind)),
  }
}
