import { useEffect, useState } from 'react';
import { loadSettings, saveSettings, type DanmakuSettings } from '../model/danmaku/settings';

let sessionSettings: DanmakuSettings | null = null;

/** 切换分 P 时继承最近的弹幕偏好；持久化写入失败时仍可复用内存设置。 */
export function useDanmakuSettings() {
  const [settings, setSettings] = useState(() => sessionSettings ?? loadSettings(localStorage));

  useEffect(() => {
    sessionSettings = settings;
    saveSettings(localStorage, settings);
  }, [settings]);

  return [settings, setSettings] as const;
}
