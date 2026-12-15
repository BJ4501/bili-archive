import ArrowSelect from '@/shared/ui/ArrowSelect';
import { useState } from 'react';
import { useBeforeUnload, useLocation, useNavigate, unstable_usePrompt as usePrompt } from 'react-router';
import { getSettings, putSettings } from '@/api/admin';
import { useAction } from '@/shared/hooks/useAction';
import { useResource } from '@/shared/hooks/useResource';
import ActionResult from '@/shared/ui/ActionResult';
import StatusMessage from '@/shared/ui/StatusMessage';
import Icon from '@/shared/ui/Icon';
import { Button } from '@/shared/ui/primitives';
import { AdminHeader, AdminPage } from '../components/structure';
import { Appearance, DiskUsage, RefreshSchedule, SettingControl } from '../components/SettingsControls';
import {
  SETTING_FIELDS,
  SETTING_GROUPS,
  diffSettings,
  qualityPolicyLabel,
  toForm,
  type FormValue,
  type SettingField,
} from '../model/settings';
import './settings.css';

function describe(field: SettingField, value: FormValue | undefined) {
  if (typeof value === 'boolean') return value ? '开启' : '关闭';
  if (!value) return '未设置';
  if (field.key === 'webhook_url') return '已设置（隐藏）';
  if (field.kind === 'quality') return qualityPolicyLabel(value);
  if (field.key === 'bandwidth_limit') return value === '0' ? '不限速' : value + '/s';
  if (field.kind === 'datetime') return value.replace('T', ' ');
  if (field.kind === 'codecs') return value.toUpperCase().replaceAll(',', ' → ');
  return value;
}

export default function SettingsPage() {
  const { data, setData, error, loading } = useResource(getSettings);
  const { hash } = useLocation();
  const navigate = useNavigate();
  const action = useAction();
  // 旧的限流锚点仍指向合并后的分组。
  const group =
    SETTING_GROUPS.find((item) => '#settings-' + item.id === (hash === '#settings-2' ? '#settings-1' : hash)) ??
    SETTING_GROUPS[0];
  const [draft, setDraft] = useState<Record<string, FormValue | null>>({});
  const [review, setReview] = useState(false);
  const [sources, setSources] = useState(false);
  const [saved, setSaved] = useState(false);
  const original = toForm(data?.effective ?? {});
  const env = toForm(data?.env ?? {});
  const form = { ...original };
  for (const [key, value] of Object.entries(draft)) form[key] = value ?? env[key]!;
  const { changes, errors } = diffSettings(form, data?.effective ?? {});
  // 只有显式恢复才删除覆盖项，即使环境值碰巧与当前值相等。
  for (const [key, value] of Object.entries(draft))
    if (value === null) {
      changes[key] = null;
      delete errors[key];
    }
  const pending = SETTING_FIELDS.filter(({ key }) => key in changes || key in errors);
  const dirty = pending.length > 0;
  const invalid = Object.keys(errors).length;
  usePrompt({
    when: ({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname,
    message: '离开设置页将丢失未保存的修改，确定离开？',
  });
  useBeforeUnload((event) => {
    if (dirty) {
      event.preventDefault();
      event.returnValue = true;
    }
  });
  function select(id: string) {
    void navigate('#settings-' + id, { replace: true });
    setReview(false);
    window.scrollTo(0, 0);
  }
  function indicator(id: string) {
    const fields = pending.filter((field) => field.group === id);
    return fields.some((field) => errors[field.key]) ? '待修正' : fields.length ? String(fields.length) : '';
  }
  function update(next: typeof draft) {
    setDraft(next);
    setSaved(false);
    action.setFailure(null);
  }
  function edit(key: string, value: FormValue | null) {
    update({ ...draft, [key]: value });
  }
  function undo(key: string) {
    const next = { ...draft };
    delete next[key];
    update(next);
  }
  function save() {
    if (!dirty || invalid) return;
    void action.run(async () => {
      setData(await putSettings(changes));
      setDraft({});
      setReview(false);
      setSaved(true);
      return '已保存 ' + pending.length + ' 项设置';
    });
  }
  return (
    <AdminPage className="st-page">
      <AdminHeader>
        <h1>
          <Icon name="settings" />
          设置
        </h1>
        {saved && <ActionResult message={action.message} />}
      </AdminHeader>
      <div className="st-layout">
        <nav aria-label="设置分组" className="st-nav">
          {SETTING_GROUPS.map(({ id, label, icon }) => {
            const mark = indicator(id);
            return (
              <button key={id} aria-current={id === group.id ? 'page' : undefined} onClick={() => select(id)}>
                <Icon name={icon} />
                {label}
                {mark && <small className={mark === '待修正' ? 'text-danger' : ''}>{mark}</small>}
              </button>
            );
          })}
        </nav>
        <div className="st-main">
          <StatusMessage loading={!data && loading} error={error} />
          <section className="st-panel" aria-label={group.label}>
            <header>
              <h2>{group.label}</h2>{' '}
              <ArrowSelect
                aria-label="设置分组"
                className="st-picker"
                value={group.id}
                onChange={(e) => select(e.target.value)}
              >
                {SETTING_GROUPS.map(({ id, label }) => (
                  <option key={id} value={id}>
                    {label}
                    {indicator(id) && ' · ' + indicator(id)}
                  </option>
                ))}
              </ArrowSelect>
              {group.id === 'appearance' ? (
                <span>本机偏好</span>
              ) : (
                <Button variant="link" aria-pressed={sources} onClick={() => setSources(!sources)}>
                  {sources ? '隐藏' : '查看'}配置来源
                </Button>
              )}
            </header>
            {group.id === 'appearance' ? (
              <Appearance />
            ) : (
              data && (
                <fieldset disabled={action.busy} key={group.id}>
                  {group.id === '4' && <DiskUsage />}
                  {SETTING_FIELDS.filter((field) => field.group === group.id).map((field) => {
                    const { key, label, kind, hint } = field;
                    const changed = key in changes || key in errors;
                    const override = key in data.overrides;
                    return (
                      <div className={'st-row st-' + kind} key={key}>
                        <div className="st-info">
                          <div>
                            <label htmlFor={kind === 'codecs' || kind === 'quiet' ? undefined : key}>{label}</label>
                            {changed ? (
                              <button className="st-link" onClick={() => undo(key)}>
                                {draft[key] === null ? '待恢复' : '已修改'} · 撤销
                              </button>
                            ) : (
                              override && (
                                <button className="st-link" onClick={() => edit(key, null)}>
                                  恢复默认
                                </button>
                              )
                            )}
                          </div>
                          <p id={key + '-hint'}>{hint}</p>
                          {sources && (
                            <p className="st-source">
                              {override ? '已覆盖 · ' : ''}环境默认值 {describe(field, env[key])}
                            </p>
                          )}
                        </div>
                        <div className="st-control">
                          <SettingControl
                            field={field}
                            value={form[key]!}
                            error={errors[key]}
                            change={(value) => edit(key, value)}
                          />
                          {errors[key] && (
                            <p role="alert" id={key + '-error'}>
                              {kind === 'quiet' ? '请补全开始和结束时间' : errors[key]}
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })}
                  {group.id === '3' && <RefreshSchedule />}
                </fieldset>
              )
            )}
          </section>
          {dirty && (
            <div className="st-save">
              <ActionResult failure={action.failure} />
              {review && (
                <div className="st-review">
                  {pending.map((field) => (
                    <button key={field.key} onClick={() => select(field.group)}>
                      <strong>{field.label}</strong>
                      <span>
                        {describe(field, original[field.key])} →{' '}
                        {errors[field.key]
                          ? '待修正'
                          : (draft[field.key] === null ? '恢复默认 · ' : '') + describe(field, form[field.key])}
                      </span>
                      <Icon name="right" />
                    </button>
                  ))}
                </div>
              )}
              <div className="st-actions">
                <button className="st-link" aria-expanded={review} onClick={() => setReview(!review)}>
                  {invalid ? invalid + ' 项待修正' : pending.length + ' 项修改'}
                  <Icon name="down" className={review ? '' : 'rotate-180'} />
                </button>
                <Button
                  variant="link"
                  disabled={action.busy}
                  onClick={() => {
                    update({});
                    setReview(false);
                  }}
                >
                  放弃修改
                </Button>
                <Button variant="primary" disabled={action.busy || !!invalid} onClick={save}>
                  {action.busy ? '保存中…' : '保存设置'}
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </AdminPage>
  );
}
