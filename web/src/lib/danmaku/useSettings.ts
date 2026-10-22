import { reactive, watch } from 'vue'
import { loadSettings, saveSettings, type DanmakuSettings } from './settings'

let shared: DanmakuSettings | null = null

export function useDanmakuSettings(): DanmakuSettings {
  if (!shared) {
    const settings = reactive(loadSettings(localStorage))
    watch(settings, () => saveSettings(localStorage, settings), { deep: true })
    shared = settings
  }
  return shared
}
