import { useEffect, useState } from 'react';
import {
  createQrcode,
  getBiliStatus,
  importCookie,
  pollQrcode,
  setAccountMode,
  type AccountMode,
  type QrState,
  type QrTicket,
} from '@/api/admin';
import { useAction } from '@/shared/hooks/useAction';
import { useResource } from '@/shared/hooks/useResource';
import { describeError } from '@/shared/lib/errors';
import ActionResult from '@/shared/ui/ActionResult';
import StatusMessage from '@/shared/ui/StatusMessage';
import Icon from '@/shared/ui/Icon';
import { Button, Input, Panel, Textarea, checkClass, fieldClass, panelClass } from '@/shared/ui/primitives';
import { CIRCUIT_LABELS } from '../model/stats';
import { AdminHeader, AdminPage, adminGridClass, formClass, kvClass } from '../components/structure';

const QR_POLL_MS = 2000;
const STATUS_LABELS: Record<string, string> = { logged_out: '未登录', active: '已登录', expired: '已过期' };
const QR_LABELS: Record<QrState, string> = {
  waiting: '等待扫码',
  scanned: '已扫码，请在手机上确认',
  expired: '二维码已过期',
  success: '登录成功',
};

/** 管理 B 站工作账号、扫码及凭证导入；扫码失败或过期后停止自动轮询。 */
export default function AccountPage() {
  const { data: status, setData: setStatus, error, loading, reload } = useResource(getBiliStatus);
  const [mode, setMode] = useState<AccountMode>('main');
  const [targetMid, setTargetMid] = useState('');
  const modeAction = useAction();

  useEffect(() => {
    if (!status) return;

    setMode(status.mode);
    setTargetMid(status.target_mid && status.mode === 'alt' ? String(status.target_mid) : '');
  }, [status]);

  const targetError = mode === 'alt' && !/^[1-9]\d*$/.test(targetMid.trim()) ? '请填写目标账号 mid（正整数）' : null;
  const saveMode = () =>
    modeAction.run(async () => {
      if (targetError) throw new Error(targetError);

      setStatus(await setAccountMode(mode, mode === 'alt' ? Number(targetMid.trim()) : null));
      return mode === 'alt' ? '已切换到小号模式' : '已切换到主号模式';
    });

  const [qr, setQr] = useState<QrTicket | null>(null);
  const [qrState, setQrState] = useState<QrState | null>(null);
  const [qrMessage, setQrMessage] = useState<string | null>(null);
  const [pollFailure, setPollFailure] = useState<string | null>(null);
  const qrAction = useAction();
  const generating = qrAction.busy;

  // 生成新票据时先撤销旧轮询，避免旧二维码的响应覆盖新状态。
  useEffect(() => {
    if (!qr || generating) return;

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;

    async function poll(): Promise<void> {
      setPollFailure(null);

      try {
        const result = await pollQrcode(qr!.key, controller.signal);
        if (controller.signal.aborted) return;

        setQrState(result.state);
        setQrMessage(result.message);

        if (result.state === 'success') {
          setQr(null);
          await reload();
        } else if (result.state !== 'expired')
          timer = setTimeout(() => {
            void poll();
          }, QR_POLL_MS);
      } catch (error) {
        if (!controller.signal.aborted) setPollFailure(describeError(error));
      }
    }

    // 用请求完成后的 setTimeout 串行轮询，慢响应不会与下一轮请求重叠。
    timer = setTimeout(() => {
      void poll();
    }, QR_POLL_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [qr, generating, reload]);

  const startQr = () =>
    qrAction.run(async () => {
      setPollFailure(null);
      setQr(await createQrcode());
      setQrState('waiting');
      setQrMessage(null);
    });

  const [cookie, setCookie] = useState('');
  const [refreshToken, setRefreshToken] = useState('');
  const [cookieWarnings, setCookieWarnings] = useState<string[]>([]);
  const cookieAction = useAction();

  const submitCookie = () =>
    cookieAction.run(async () => {
      if (!cookie.trim()) throw new Error('请粘贴 Cookie');

      const result = await importCookie(cookie.trim(), refreshToken.trim() || null);
      setStatus(result.status);
      setCookieWarnings(result.warnings);

      // 导入完成后清空凭证草稿，避免敏感明文持续留在表单中。
      setCookie('');
      setRefreshToken('');
      return result.status.logged_in ? 'Cookie 已导入' : 'Cookie 已保存，但校验未通过';
    });

  return (
    <AdminPage>
      <AdminHeader>
        <h1>
          <Icon name="account" />
          账号
        </h1>
      </AdminHeader>
      <StatusMessage loading={loading && !status} error={error} />
      {status && (
        <div className="account-overview">
          <Panel aria-label="登录状态">
            <div className="account-heading">
              <span className="account-avatar">
                <Icon name="account" />
              </span>
              <h2>登录状态</h2>
            </div>
            {!!status.notices.length && (
              <ul className="plain-list list-none">
                {status.notices.map((notice) => (
                  <li key={notice} className="notice text-warn">
                    {notice}
                  </li>
                ))}
              </ul>
            )}
            <dl className={kvClass}>
              <dt>模式</dt>
              <dd data-testid="account-mode">{status.mode === 'alt' ? '小号模式' : '主号模式'}</dd>
              <dt>状态</dt>
              <dd data-testid="account-status">{STATUS_LABELS[status.status] ?? status.status}</dd>
              <dt>用户</dt>
              <dd>
                {status.uname ?? '—'}
                {status.mid ? `（mid ${status.mid}）` : ''}
              </dd>
              {status.mode === 'alt' && (
                <>
                  <dt>目标账号</dt>
                  <dd>{status.target_mid ?? '未设置'}</dd>
                </>
              )}
              <dt>Cookie 自动刷新</dt>
              <dd>{status.auto_refresh ? '开启' : '关闭'}</dd>
              <dt>设备指纹</dt>
              <dd>{status.fingerprint.activated ? '已激活' : '未激活'}</dd>
              <dt>熔断</dt>
              <dd>{CIRCUIT_LABELS[status.circuit.state] ?? status.circuit.state}</dd>
              {status.last_check_error && (
                <>
                  <dt>上次校验</dt>
                  <dd className="text-danger">{status.last_check_error}</dd>
                </>
              )}
            </dl>
          </Panel>
          <form
            className={`${panelClass} ${formClass}`}
            aria-label="账号模式"
            onSubmit={(event) => {
              event.preventDefault();
              void saveMode();
            }}
          >
            <h2>账号模式</h2>
            <label className={checkClass}>
              <input type="radio" name="mode" value="main" checked={mode === 'main'} onChange={() => setMode('main')} />
              主号模式（登录本人账号，可访问私密收藏夹）
            </label>
            <label className={checkClass}>
              <input type="radio" name="mode" value="alt" checked={mode === 'alt'} onChange={() => setMode('alt')} />
              小号模式（只拉取目标账号的公开收藏夹）
            </label>
            {mode === 'alt' && (
              <label className={fieldClass}>
                <span>目标账号 mid</span>
                <Input
                  value={targetMid}
                  onChange={(event) => setTargetMid(event.currentTarget.value)}
                  inputMode="numeric"
                  name="target_mid"
                  aria-invalid={!!targetError}
                />
              </label>
            )}
            {mode === 'alt' && targetError && <p className="notice error text-danger">{targetError}</p>}
            <div>
              <Button type="submit" variant="primary" disabled={modeAction.busy}>
                保存模式
              </Button>
            </div>
            <ActionResult {...modeAction} />
          </form>
        </div>
      )}
      <div className={adminGridClass}>
        <Panel aria-label="扫码登录">
          <h2>扫码登录</h2>
          <Button disabled={generating} onClick={startQr}>
            {qr ? '重新生成二维码' : '生成二维码'}
          </Button>
          {qr && (
            <div className="qr mt-3">
              <img
                src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(qr.svg)}`}
                alt="登录二维码"
                width={200}
                height={200}
                className="block rounded-panel border border-border bg-white p-2"
              />
            </div>
          )}
          {qrState && (
            <p className="notice text-muted" role="status" data-testid="qr-state">
              {QR_LABELS[qrState]}
              {qrMessage ? `：${qrMessage}` : ''}
            </p>
          )}
          <ActionResult failure={qrAction.failure || pollFailure} />
        </Panel>
        <form
          className={`${panelClass} ${formClass}`}
          aria-label="导入 Cookie"
          onSubmit={(event) => {
            event.preventDefault();
            void submitCookie();
          }}
        >
          <h2>导入 Cookie</h2>
          <label className={fieldClass}>
            <span>Cookie 或 cookies.txt 内容</span>
            <Textarea
              value={cookie}
              onChange={(event) => setCookie(event.currentTarget.value)}
              name="cookie"
              rows={4}
              autoComplete="off"
              spellCheck={false}
              className="text-sm!"
            />
          </label>
          <label className={fieldClass}>
            <span>refresh_token（可选）</span>
            <Input
              value={refreshToken}
              onChange={(event) => setRefreshToken(event.currentTarget.value)}
              name="refresh_token"
              autoComplete="off"
            />
          </label>
          <div>
            <Button type="submit" variant="primary" disabled={cookieAction.busy}>
              导入
            </Button>
          </div>
          <ActionResult {...cookieAction} />
          {!!cookieWarnings.length && (
            <ul className="plain-list list-none">
              {cookieWarnings.map((warning) => (
                <li key={warning} className="notice text-warn">
                  {warning}
                </li>
              ))}
            </ul>
          )}
        </form>
      </div>
    </AdminPage>
  );
}
