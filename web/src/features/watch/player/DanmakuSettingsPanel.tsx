import { useEffect, useState } from 'react';
import { DEFAULT_SETTINGS, DISPLAY_AREAS, type DisplayArea, type DanmakuSettings } from './model/danmaku/settings';
import { checkClass } from '@/shared/ui/primitives';

const AREA_LABELS: Record<DisplayArea, string> = { 0.25: '1/4 屏', 0.5: '半屏', 1: '全屏' };
const fieldClass = 'field flex flex-col gap-1 text-white/75';
const inputClass =
  'rounded-button border border-white/14 bg-white/6 px-2 py-1 text-inherit focus:border-accent focus:outline-none [&_option]:bg-[#222326] [&_option]:text-[#e7e9eb]';

/** 显示偏好即时生效；屏蔽词保留输入草稿，失焦后再提交规则列表。 */
export default function DanmakuSettingsPanel({
  settings,
  onChange,
  onExport,
  exporting = false,
  exportError = null,
}: {
  settings: DanmakuSettings;
  onChange: (patch: Partial<DanmakuSettings>) => void;
  onExport?: () => void;
  exporting?: boolean;
  exportError?: string | null;
}) {
  const [blocked, setBlocked] = useState(settings.blocked.join('\n'));

  useEffect(() => setBlocked(settings.blocked.join('\n')), [settings.blocked]);

  const percent = (key: 'opacity' | 'density' | 'fontScale') => Math.round(settings[key] * 100);

  return (
    <form
      className="danmaku-settings flex flex-col gap-3 rounded-panel border border-white/10 bg-[rgb(33_34_38/96%)] p-4 text-sm text-white/90 shadow-[0_4px_16px_rgb(0_0_0/24%)]"
      aria-label="弹幕设置"
      onSubmit={(event) => event.preventDefault()}
    >
      <label className={checkClass}>
        <input
          type="checkbox"
          checked={settings.enabled}
          onChange={(event) => onChange({ enabled: event.currentTarget.checked })}
        />
        显示弹幕
      </label>
      <label className={fieldClass}>
        <span>不透明度 {percent('opacity')}%</span>
        <input
          type="range"
          min={10}
          max={100}
          step={5}
          value={percent('opacity')}
          onChange={(event) => onChange({ opacity: event.currentTarget.valueAsNumber / 100 })}
        />
      </label>
      <label className={fieldClass}>
        <span>显示区域</span>
        <select
          className={inputClass}
          value={settings.area}
          onChange={(event) => onChange({ area: Number(event.currentTarget.value) as DisplayArea })}
        >
          {DISPLAY_AREAS.map((area) => (
            <option key={area} value={area}>
              {AREA_LABELS[area]}
            </option>
          ))}
        </select>
      </label>
      <label className={fieldClass}>
        <span>密度 {percent('density')}%</span>
        <input
          type="range"
          min={0}
          max={100}
          step={10}
          value={percent('density')}
          onChange={(event) => onChange({ density: event.currentTarget.valueAsNumber / 100 })}
        />
      </label>
      <label className={fieldClass}>
        <span>字号 {percent('fontScale')}%</span>
        <input
          type="range"
          min={50}
          max={200}
          step={10}
          value={percent('fontScale')}
          onChange={(event) => onChange({ fontScale: event.currentTarget.valueAsNumber / 100 })}
        />
      </label>
      <fieldset className="kinds flex gap-3 rounded-button border border-white/14 px-3 py-2">
        <legend className="px-1 text-white/60">类型</legend>
        <label className={checkClass}>
          <input
            type="checkbox"
            checked={settings.showScroll}
            onChange={(event) => onChange({ showScroll: event.currentTarget.checked })}
          />
          滚动
        </label>
        <label className={checkClass}>
          <input
            type="checkbox"
            checked={settings.showTop}
            onChange={(event) => onChange({ showTop: event.currentTarget.checked })}
          />
          顶部
        </label>
        <label className={checkClass}>
          <input
            type="checkbox"
            checked={settings.showBottom}
            onChange={(event) => onChange({ showBottom: event.currentTarget.checked })}
          />
          底部
        </label>
      </fieldset>
      <label className={fieldClass}>
        <span>屏蔽词（每行一个，/正则/ 形式为正则）</span>
        <textarea
          className={`${inputClass} resize-y`}
          value={blocked}
          onChange={(event) => setBlocked(event.currentTarget.value)}
          onBlur={() =>
            onChange({
              blocked: blocked
                .split('\n')
                .map((line) => line.trim())
                .filter(Boolean),
            })
          }
          rows={3}
          spellCheck={false}
        />
      </label>
      {onExport && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="rounded-button border border-white/14 bg-white/6 px-3 py-1 text-inherit enabled:hover:border-accent disabled:opacity-60"
            disabled={exporting}
            onClick={onExport}
          >
            {exporting ? '导出中…' : '导出 ASS'}
          </button>
          <span className="text-white/55">按当前设置与视频分辨率导出</span>
          {exportError && (
            <p className="basis-full text-danger" role="alert">
              {exportError}
            </p>
          )}
        </div>
      )}
      <button type="button" onClick={() => onChange({ ...DEFAULT_SETTINGS, blocked: settings.blocked })}>
        恢复显示默认值（保留屏蔽词）
      </button>
    </form>
  );
}
