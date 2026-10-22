import { CONFIG_KEY, NOTICE_KEY, parseConfig, serializeConfig, type Config } from './config'

export function loadConfig(): Config {
  return parseConfig(GM_getValue<unknown>(CONFIG_KEY, null))
}

export function saveConfig(config: Config): void {
  GM_setValue(CONFIG_KEY, serializeConfig(config))
}

export function noticeDismissed(): boolean {
  return GM_getValue<unknown>(NOTICE_KEY, false) === true
}

export function dismissNotice(): void {
  GM_setValue(NOTICE_KEY, true)
}
