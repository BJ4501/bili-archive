import { useState } from 'react';
import { getSettings, putSettings, type SettingsState } from '@/api/admin';
import { getThemePreference, setThemePreference, type ThemePreference } from '@/app/theme';
import { useAction } from '@/shared/hooks/useAction';
import { useResource } from '@/shared/hooks/useResource';
import ActionResult from '@/shared/ui/ActionResult';
import StatusMessage from '@/shared/ui/StatusMessage';
import Icon from '@/shared/ui/Icon';
import { Badge, Button, Input, Select, checkClass, fieldClass, panelClass } from '@/shared/ui/primitives';
import QualitySelect from '../components/QualitySelect';
import { AdminHeader, AdminPage } from '../components/structure';
import {
  SETTING_FIELDS,
  SETTING_GROUPS,
  diffSettings,
  toForm,
  toFormValue,
  type SettingField,
  type SettingsForm,
} from '../model/settings';

const DANMAKU_TIERS = '<7 天每天；7–30 天每 3 天；30–365 天每 14 天；>365 天每 60 天';
const COMMENT_TIERS = '<7 天每天；7–30 天每周；30–365 天每月；>365 天每季度';

/** 编辑运行时覆盖值；按规范化后的差异提交，并以服务端返回值更新表单。 */
export default function SettingsPage() {
  const { data, setData, error, loading } = useResource(getSettings);
  const [draft, setDraft] = useState<SettingsForm | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // 已编辑的草稿不随后台数据刷新被覆盖，保存或重置成功后再同步。
  const form = draft ?? toForm(data?.effective ?? {});
  const action = useAction();
  const [theme, setTheme] = useState(getThemePreference);
  const [themeFailure, setThemeFailure] = useState<string | null>(null);

  function apply(state: SettingsState): void {
    setData(state);
    setDraft(toForm(state.effective));
    setErrors({});
  }

  const edit = (key: string, value: string | boolean) => setDraft({ ...form, [key]: value });
  const envText = (field: SettingField): string => {
    const value = toFormValue(field, data?.env[field.key]);
    return typeof value === 'boolean' ? (value ? '开' : '关') : value === '' ? '（空）' : value;
  };

  const save = () =>
    action.run(async () => {
      if (!data) return;

      const diff = diffSettings(form, data.effective);
      setErrors(diff.errors);
      if (Object.keys(diff.errors).length) throw new Error('请修正标红的设置项');
      if (!Object.keys(diff.changes).length) return '没有需要保存的修改';

      apply(await putSettings(diff.changes));
      return `已保存 ${Object.keys(diff.changes).length} 项设置`;
    });

  const reset = (field: SettingField) =>
    action.run(async () => {
      // null 删除数据库覆盖；空字符串是实际配置值，不能用于恢复默认。
      apply(await putSettings({ [field.key]: null }));
      return `「${field.label}」已恢复为环境变量值`;
    });

  return (
    <AdminPage>
      <AdminHeader>
        <h1>
          <Icon name="settings" />
          设置
        </h1>
      </AdminHeader>
      <StatusMessage loading={loading && !data} error={error} />
      <nav className="settings-nav" aria-label="设置分组">
        <a href="#settings-appearance">外观</a>
        {data &&
          SETTING_GROUPS.map((group, index) => (
            <a key={group} href={`#settings-${index}`}>
              {group}
            </a>
          ))}
      </nav>
      <div className="settings-form">
        <fieldset id="settings-appearance" className={`${panelClass} [&>legend+*]:clear-both`}>
          <legend className="float-left mb-4 w-full border-b border-border pb-3 text-lg font-medium">外观</legend>
          <div className="setting-row">
            <label className={fieldClass}>
              <span>显示模式</span>
              <Select
                value={theme}
                aria-describedby="theme-hint"
                onChange={(event) => {
                  const value = event.currentTarget.value as ThemePreference;
                  setTheme(value);
                  setThemeFailure(setThemePreference(value) ? null : '已切换主题，但无法保存到当前浏览器。');
                }}
              >
                <option value="system">跟随系统</option>
                <option value="light">浅色</option>
                <option value="dark">深色</option>
              </Select>
            </label>
            <p id="theme-hint" className="mt-1 text-sm text-weak">
              即时生效，仅保存在当前浏览器。
            </p>
          </div>
          <ActionResult failure={themeFailure} />
        </fieldset>
      </div>
      {data && (
        <form
          className="settings-form flex flex-col gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          {SETTING_GROUPS.map((group, index) => (
            <fieldset key={group} id={`settings-${index}`} className={`${panelClass} [&>legend+*]:clear-both`}>
              {/* legend 浮动成卡片内标题，后续内容清除浮动，避免默认图例切开边框。 */}
              <legend className="float-left mb-4 w-full border-b border-border pb-3 text-lg font-medium">
                {group}
              </legend>
              {SETTING_FIELDS.filter((field) => field.group === group).map((field) => (
                <div
                  key={field.key}
                  className="setting-row mb-4 last:mb-0 [&_input:not([type=checkbox])]:max-w-[392px] [&_select]:max-w-[392px]"
                >
                  {field.kind === 'bool' ? (
                    <label className={checkClass}>
                      <input
                        className="switch"
                        type="checkbox"
                        name={field.key}
                        checked={Boolean(form[field.key])}
                        onChange={(event) => edit(field.key, event.currentTarget.checked)}
                      />
                      {field.label}
                    </label>
                  ) : (
                    <label className={fieldClass}>
                      <span>{field.label}</span>
                      {field.kind === 'quality' ? (
                        <QualitySelect
                          value={String(form[field.key])}
                          label={field.label}
                          onChange={(value) => edit(field.key, value)}
                        />
                      ) : (
                        <Input
                          type={field.kind === 'datetime' ? 'datetime-local' : undefined}
                          value={String(form[field.key] ?? '')}
                          onChange={(event) => edit(field.key, event.currentTarget.value)}
                          name={field.key}
                          aria-invalid={!!errors[field.key]}
                          aria-describedby={`${field.key}-hint`}
                          autoComplete="off"
                        />
                      )}
                    </label>
                  )}
                  <p id={`${field.key}-hint`} className="mt-1 text-sm text-weak">
                    {field.hint && <span>{field.hint}；</span>}环境变量值：{envText(field)}
                    {field.key in data.overrides && (
                      <>
                        <Badge className="ml-2">已覆盖</Badge>
                        <Button variant="link" disabled={action.busy} onClick={() => reset(field)}>
                          恢复默认
                        </Button>
                      </>
                    )}
                  </p>
                  {errors[field.key] && <p className="notice error text-danger">{errors[field.key]}</p>}
                </div>
              ))}
              {group === '刷新策略' && (
                <>
                  <p className="text-sm text-muted">弹幕刷新（F-DM-4）：{DANMAKU_TIERS}；失效视频停止刷新。</p>
                  <p className="text-sm text-muted">评论刷新（F-CM-4）：{COMMENT_TIERS}。</p>
                </>
              )}
            </fieldset>
          ))}
          <div className="form-actions flex items-center gap-4">
            <Button type="submit" variant="primary" disabled={action.busy}>
              保存设置
            </Button>
            <ActionResult {...action} />
          </div>
        </form>
      )}
    </AdminPage>
  );
}
