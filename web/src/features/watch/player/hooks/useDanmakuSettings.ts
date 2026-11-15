import { useEffect, useState } from 'react';
import { loadSettings, saveSettings, type DanmakuSettings } from '../model/danmaku/settings';

let sessionSettings: DanmakuSettings | null = null;

export function useDanmakuSettings() {
  const [settings, setSettings] = useState(() => sessionSettings ?? loadSettings(localStorage));
  useEffect(() => {
    sessionSettings = settings;
    saveSettings(localStorage, settings);
  }, [settings]);
  return [settings, setSettings] as const;
}
