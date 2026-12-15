import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { createQrcode, pollQrcode, importCookie, type QrTicket, type QrState, type CookieResult } from '@/api/admin';
import { useAction } from '@/shared/hooks/useAction';
import { describeError } from '@/shared/lib/errors';
import ActionResult from '@/shared/ui/ActionResult';
import Icon from '@/shared/ui/Icon';
import { Button, Input, Textarea, fieldClass } from '@/shared/ui/primitives';

const qrLabels: Record<QrState, string> = {
  waiting: '等待扫码',
  scanned: '已扫码，请在手机上确认',
  expired: '二维码已过期',
  success: '登录成功',
};

export function QrLogin({ disabled, onSuccess }: { disabled: boolean; onSuccess: () => void }) {
  const [ticket, setTicket] = useState<QrTicket | null>(null);
  const [state, setState] = useState<QrState>('waiting');
  const [message, setMessage] = useState('');
  const [failure, setFailure] = useState('');
  const action = useAction();
  const complete = useEffectEvent(onSuccess);
  function generate() {
    void action.run(async () => {
      setTicket(null);
      setState('waiting');
      setMessage('');
      setFailure('');
      setTicket(await createQrcode());
    });
  }

  useEffect(() => {
    if (!ticket) return;
    const controller = new AbortController();
    const key = ticket.key;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const result = await pollQrcode(key, controller.signal);
        if (controller.signal.aborted) return;
        setState(result.state);
        setMessage(result.message ?? '');
        if (result.state === 'success') {
          setTicket(null);
          complete();
        } else if (result.state !== 'expired') timer = setTimeout(poll, 2000);
      } catch (error) {
        if (!controller.signal.aborted) setFailure(describeError(error));
      }
    }
    timer = setTimeout(poll, 2000);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [ticket]);

  const retry = !!failure || !!action.failure;
  return (
    <section aria-label="扫码登录" className="ba-qr">
      {ticket && !failure ? (
        <div className="ba-code">
          <img
            src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(ticket.svg)}
            alt="登录二维码"
            width={192}
            height={192}
          />
          {state === 'expired' && <strong>已过期</strong>}
        </div>
      ) : (
        <div className="ba-scan" aria-hidden="true">
          <svg
            viewBox="0 0 64 64"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M6 18V6h12m28 0h12v12M6 46v12h12m28 0h12V46" />
            <path d="M16 16h11v11H16zM37 16h11v11H37zM16 37h11v11H16zM37 37h5v5h6v6m-11 0h1m10-11h.1" />
          </svg>
        </div>
      )}
      {ticket && !failure && (
        <div>
          <strong role="status" data-testid="qr-state">
            {qrLabels[state]}
          </strong>
          {message && message !== qrLabels[state] && <p>{message}</p>}
        </div>
      )}
      {!retry && state !== 'expired' && (
        <p>
          使用哔哩哔哩手机客户端扫码登录
          {ticket && state === 'waiting' && <span>二维码有效期 {ticket.expires_in} 秒</span>}
        </p>
      )}
      <ActionResult failure={action.failure || failure} />
      <Button
        variant={!ticket || retry || state === 'expired' ? 'primary' : 'default'}
        disabled={disabled || action.busy}
        onClick={generate}
      >
        {action.busy ? '生成中…' : retry ? '重试' : ticket ? '重新生成二维码' : '生成二维码'}
      </Button>
    </section>
  );
}

// 多站点导出文件只取 B 站条目，保留 HttpOnly 标记和制表符。
function cookieText(text: string) {
  const rows = text.split(/\r?\n/);
  if (!rows.some((row) => row.split('\t').length === 7)) return text;
  return rows.filter((row) => /^(?:#HttpOnly_)?(?:[\w-]*\.)*bilibili\.com\t/i.test(row)).join('\n');
}

export function CookieLogin({
  disabled,
  onBusy,
  onResult,
}: {
  disabled: boolean;
  onBusy: (busy: boolean) => void;
  onResult: (response: CookieResult) => void;
}) {
  const [cookie, setCookie] = useState('');
  const [token, setToken] = useState('');
  const [visible, setVisible] = useState(false);
  const [reading, setReading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const action = useAction();
  const text = cookieText(cookie).trim();
  const valid = ['SESSDATA', 'bili_jct'].every((name) =>
    new RegExp('(?:^|[;\\n\\t])\\s*' + name + '(?:\\s*=\\s*|\\t)[^;\\s]+').test(text.replace(/^cookie:/i, '')),
  );
  function clear() {
    setCookie('');
    setToken('');
    setVisible(false);
    action.setFailure(null);
  }
  async function readFile(file: File) {
    setReading(true);
    clear();
    try {
      const contents = cookieText(await file.text());
      if (!contents.trim()) throw new Error();
      setCookie(contents);
    } catch {
      action.setFailure('未读取到 B 站 Cookie，请检查文件内容。');
    } finally {
      setReading(false);
    }
  }
  function submit() {
    if (!valid || disabled || reading) return;
    void action.run(async () => {
      onBusy(true);
      try {
        const result = await importCookie(text, token.trim() || null);
        clear();
        onResult(result);
      } finally {
        onBusy(false);
      }
    });
  }
  return (
    <form
      className="ba-cookie"
      aria-label="导入 Cookie"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <p className="ba-hint">
        <Icon name="alert" />
        Cookie 包含登录凭证，请勿分享给他人。
      </p>
      <div>
        <div className="ba-heading">
          <label htmlFor="ba-cookie">Cookie</label>
          <input
            ref={fileInput}
            type="file"
            hidden
            accept=".txt,text/plain"
            aria-label="选择 cookies.txt"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void readFile(file);
            }}
          />
          <Button variant="link" disabled={disabled || reading} onClick={() => fileInput.current?.click()}>
            选择 cookies.txt
          </Button>
        </div>
        <Textarea
          id="ba-cookie"
          className={visible ? '' : 'ba-masked'}
          rows={3}
          autoComplete="off"
          spellCheck={false}
          disabled={disabled || reading}
          placeholder="粘贴 Cookie 或 cookies.txt 内容"
          value={cookie}
          onChange={(e) => {
            setCookie(e.target.value);
            action.setFailure(null);
          }}
        />
        {cookie.trim() && !valid && <p role="alert">请检查是否包含 SESSDATA 和 bili_jct。</p>}
      </div>
      <label className={fieldClass}>
        <span>刷新令牌（可选）</span>
        <Input
          type={visible ? 'text' : 'password'}
          value={token}
          disabled={disabled || reading}
          onChange={(e) => setToken(e.target.value)}
          autoComplete="new-password"
          placeholder="用于自动刷新 Cookie"
        />
      </label>
      <div className="ba-actions">
        <Button variant="link" aria-pressed={visible} onClick={() => setVisible(!visible)}>
          {visible ? '隐藏凭证' : '显示凭证'}
        </Button>
        <Button disabled={disabled || reading || (!cookie && !token)} onClick={clear}>
          清空
        </Button>
        <Button type="submit" variant="primary" disabled={!valid || disabled || reading}>
          {action.busy ? '导入中…' : '导入'}
        </Button>
      </div>
      <ActionResult failure={action.failure} />
    </form>
  );
}
