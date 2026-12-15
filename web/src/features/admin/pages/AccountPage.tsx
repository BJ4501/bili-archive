import { useDraftGuard } from '@/shared/ui/DraftGuard';
import { useState } from 'react';
import { getBiliStatus, setAccountMode, type AccountMode, type BiliStatus } from '@/api/admin';
import { useAction } from '@/shared/hooks/useAction';
import { useResource } from '@/shared/hooks/useResource';
import ActionResult from '@/shared/ui/ActionResult';
import StatusMessage from '@/shared/ui/StatusMessage';
import Icon from '@/shared/ui/Icon';
import { Badge, Button, Input, Panel, fieldClass, panelClass } from '@/shared/ui/primitives';
import { CIRCUIT_LABELS } from '../model/stats';
import { AdminHeader, AdminPage } from '../components/structure';
import { CookieLogin, QrLogin } from '../components/AccountLogin';
import './account.css';

const modes = [
  { id: 'main', title: '主号模式', hint: '登录本人账号，归档公开和私密收藏夹。', icon: 'account' },
  { id: 'alt', title: '小号模式', hint: '登录其他账号，只归档目标用户的公开收藏夹。', icon: 'folder' },
] as const;

function Overview({ status }: { status: BiliStatus }) {
  const { logged_in: active, uname, mid, circuit, auto_refresh, fingerprint } = status;
  const expired = status.status === 'expired';
  const account = active ? uname || 'Bilibili 用户' : expired ? 'Bilibili 登录已过期' : '尚未登录 Bilibili';
  const details = [
    ['Cookie 自动刷新', auto_refresh ? '已开启' : '已关闭', auto_refresh ? 'ok' : 'off'],
    ['设备指纹', fingerprint.activated ? '已激活' : '未激活', fingerprint.activated ? 'ok' : 'off'],
    ['请求状态', CIRCUIT_LABELS[circuit.state] ?? circuit.state, circuit.state === 'closed' ? 'ok' : 'warn'],
  ];
  return (
    <Panel aria-label="登录状态" className="ba-overview">
      <div className="ba-person">
        <span className="ba-avatar" aria-hidden="true">
          {active && uname ? Array.from(uname)[0] : <Icon name="account" />}
        </span>
        <div>
          <h2>{account}</h2>
          <p>
            <span data-testid="account-mode">{status.mode === 'main' ? '主号模式' : '小号模式'}</span>
            {mid && active ? ' · UID ' + mid : ''}
            {status.mode === 'alt' ? ' · 目标 UID ' + (status.target_mid ?? '未设置') : ''}
          </p>
        </div>
        <Badge data-testid="account-status" tone={active ? 'ok' : expired ? 'warn' : 'default'}>
          {active ? '已登录' : expired ? '已过期' : '未登录'}
        </Badge>
      </div>
      <div className="ba-status">
        <dl className="ba-metrics">
          {details.map(([label, value, tone]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd className={'ba-' + tone}>{value}</dd>
            </div>
          ))}
        </dl>
        <details>
          <summary>状态说明</summary>
          <p>
            设备指纹用于识别当前访问设备。请求异常时系统会暂时停止请求，随后尝试恢复。Cookie
            自动刷新需要有效的刷新令牌。
          </p>
        </details>
      </div>
      {circuit.state !== 'closed' && circuit.notice && <p className="text-warn">{circuit.notice}</p>}
      {status.last_check_error && <p role="alert">上次校验失败 · {status.last_check_error}</p>}
      {[...new Set(status.notices)].map((notice) => (
        <p key={notice} className="text-warn">
          {notice}
        </p>
      ))}
    </Panel>
  );
}

export default function AccountPage() {
  const { data: status, setData, error, loading, reload } = useResource(getBiliStatus);
  const [draft, setDraft] = useState<{ mode: AccountMode; uid: string } | null>(null);
  const [touched, setTouched] = useState(false);
  const [method, setMethod] = useState<'qr' | 'cookie'>('qr');
  const [relogin, setRelogin] = useState(false);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState('');
  const action = useAction(true);
  const currentUid = status?.mode === 'alt' && status.target_mid ? String(status.target_mid) : '';
  const mode = draft?.mode ?? status?.mode;
  const uid = draft?.uid ?? currentUid;
  const dirty = mode !== status?.mode || (mode === 'alt' && uid.trim() !== currentUid);
  useDraftGuard(dirty);
  const invalid = mode === 'alt' && (!/^[1-9]\d*$/.test(uid.trim()) || !Number.isSafeInteger(Number(uid)));
  const open = !status?.logged_in || relogin;
  const busy = action.busy || importing || loading;
  function reset() {
    setTouched(false);
    setDraft(null);
    action.setFailure(null);
  }
  function save() {
    setTouched(true);
    if (!mode || invalid || !dirty || busy) return;
    void action.run(async () => {
      const next = await setAccountMode(mode, mode === 'alt' ? Number(uid.trim()) : null);
      setData(next);
      setRelogin(false);
      setResult('');
      reset();
      return mode === 'alt' ? '已切换到小号模式' : '已切换到主号模式';
    });
  }
  return (
    <AdminPage className="ba-page">
      <AdminHeader>
        <h1>
          <Icon name="account" />
          账号
        </h1>
        {status?.logged_in && (
          <Button
            disabled={busy}
            onClick={() => {
              setRelogin(!relogin);
              setResult('');
            }}
          >
            {relogin ? '取消登录' : '重新登录'}
          </Button>
        )}
      </AdminHeader>
      <StatusMessage loading={loading && !status} error={error} />
      {error && (
        <Button className="self-start" disabled={loading} onClick={() => void reload()}>
          重新加载
        </Button>
      )}
      {status && (
        <>
          <Overview status={status} />
          {result && (
            <p
              className={'ba-feedback' + (!status.logged_in && method === 'cookie' ? ' ba-failed' : '')}
              data-testid={method === 'qr' ? 'qr-state' : undefined}
              role="status"
            >
              {result}
            </p>
          )}
          <div className={'ba-columns' + (open ? '' : ' ba-single')}>
            {open && (
              <Panel
                className="ba-login"
                aria-label="登录方式"
                key={status.account_id + '-' + status.mode + '-' + currentUid}
              >
                <div role="group" aria-label="选择登录方式" className="ba-method">
                  <button
                    disabled={busy}
                    aria-pressed={method === 'qr'}
                    onClick={() => {
                      setMethod('qr');
                      setResult('');
                    }}
                  >
                    <Icon name="grid" />
                    扫码登录
                  </button>
                  <button
                    disabled={busy}
                    aria-pressed={method === 'cookie'}
                    onClick={() => {
                      setMethod('cookie');
                      setResult('');
                    }}
                  >
                    <Icon name="key" />
                    导入 Cookie
                  </button>
                </div>
                {dirty && <p className="ba-hint">请先保存或取消模式修改，再登录。</p>}
                {/* 切换登录方式或账号时卸载旧票据，避免继续轮询原账号。 */}
                {method === 'qr' ? (
                  <QrLogin
                    key={String(dirty)}
                    disabled={busy || dirty}
                    onSuccess={() => {
                      setRelogin(false);
                      setResult('登录成功');
                      void reload();
                    }}
                  />
                ) : (
                  <CookieLogin
                    disabled={busy || dirty}
                    onBusy={setImporting}
                    onResult={(response) => {
                      setData({
                        ...response.status,
                        notices: [...new Set([...response.status.notices, ...response.warnings])],
                      });
                      setRelogin(false);
                      setResult(response.status.logged_in ? 'Cookie 已导入' : 'Cookie 已保存，但校验未通过');
                    }}
                  />
                )}
              </Panel>
            )}
            <form
              className={panelClass + ' ba-mode'}
              aria-label="账号模式"
              onSubmit={(event) => {
                event.preventDefault();
                save();
              }}
            >
              <div className="ba-heading">
                <h2>账号模式</h2>
                {dirty && <Badge tone="warn">未保存</Badge>}
              </div>
              {modes.map((item) => (
                <label key={item.id} className="ba-choice">
                  <Icon name={item.icon} />
                  <span>
                    <strong>{item.title}</strong>
                    <small>{item.hint}</small>
                  </span>
                  <input
                    type="radio"
                    name="mode"
                    value={item.id}
                    checked={item.id === mode}
                    disabled={busy}
                    onChange={() => {
                      setTouched(false);
                      action.setFailure(null);
                      setDraft({ mode: item.id, uid });
                    }}
                  />
                </label>
              ))}
              {mode === 'alt' && (
                <div>
                  <label className={fieldClass}>
                    <span>目标用户 UID</span>
                    <Input
                      value={uid}
                      inputMode="numeric"
                      name="target_mid"
                      disabled={busy}
                      aria-invalid={touched && invalid}
                      aria-describedby="ba-uid-tip"
                      placeholder="请输入数字 UID"
                      onBlur={() => setTouched(true)}
                      onChange={(e) => {
                        action.setFailure(null);
                        setDraft({ mode, uid: e.target.value });
                      }}
                    />
                  </label>
                  <p id="ba-uid-tip" role={touched && invalid ? 'alert' : undefined}>
                    {touched && invalid ? '请输入有效的正整数 UID' : '在目标用户的 B 站个人空间中查看 UID。'}
                  </p>
                </div>
              )}
              {dirty ? (
                <div className="ba-actions">
                  <Button disabled={busy} onClick={reset}>
                    取消
                  </Button>
                  <Button type="submit" variant="primary" disabled={busy}>
                    {action.busy ? '保存中…' : '保存模式'}
                  </Button>
                </div>
              ) : (
                <p className="ba-hint">切换模式后，登录状态以所选账号为准。</p>
              )}
              <ActionResult failure={action.failure} />
            </form>
          </div>
        </>
      )}
    </AdminPage>
  );
}
