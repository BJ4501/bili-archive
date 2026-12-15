import { useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { login } from '@/api/auth';
import { describeError } from '@/shared/lib/errors';
import { Button, Input, cardClass } from '@/shared/ui/primitives';
import Brand from '@/shared/ui/Brand';
import ArchiveArt from '@/shared/ui/ArchiveArt';
import Icon from '@/shared/ui/Icon';
import { safeNext } from './model/navigation';

/** 区分密码错误与请求故障，登录成功后仅跳转到校验过的站内地址。 */
export default function LoginPage() {
  const expired = useLocation().state?.expired;
  const navigate = useNavigate();
  const [query] = useSearchParams();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!password || busy) return;

    setBusy(true);
    setError(null);

    try {
      if (await login(password)) await navigate(safeNext(query.get('next')), { replace: true });
      else {
        setError('密码错误');
        input.current?.focus();
        input.current?.select();
      }
    } catch (error) {
      setError(describeError(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-layout">
      <div className="login-illustration" aria-hidden="true">
        <span className="brand">
          <Brand />
        </span>
        <ArchiveArt />
        <p>视频 · 弹幕 · 评论</p>
      </div>
      <form className={`login ${cardClass} flex flex-col gap-5`} onSubmit={submit}>
        <div className="login-heading">
          <span className="login-icon">
            <Icon name="archive" />
          </span>
          <span className="brand login-brand">
            <Brand />
          </span>
          <h1>管理员登录</h1>
          {expired ? (
            <p role="status" className="mt-2 text-sm text-muted">
              登录已失效，请重新登录以返回原页面。
            </p>
          ) : (
            <p>登录以管理你的 Bilibili 视频归档</p>
          )}
        </div>
        <div>
          <label htmlFor="admin-password" className="text-muted">
            管理员密码
          </label>
          <div className="relative mt-2">
            <Input
              id="admin-password"
              ref={input}
              readOnly={busy}
              value={password}
              aria-invalid={error === '密码错误'}
              aria-describedby={error ? 'login-error' : undefined}
              onChange={(event) => {
                setPassword(event.currentTarget.value);
                setError(null);
              }}
              className="w-full py-[10px]! pr-12!"
              type={visible ? 'text' : 'password'}
              name="password"
              autoComplete="current-password"
              autoFocus
              required
            />
            <button
              className="password-toggle"
              type="button"
              aria-label={visible ? '隐藏密码' : '显示密码'}
              onClick={() => setVisible(!visible)}
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M2 12Q12 -3 22 12Q12 27 2 12Z" />
                <circle cx="12" cy="12" r="3" />
                {visible && <path d="M3 3l18 18" />}
              </svg>
            </button>
          </div>
          <div className="min-h-6 pt-1 text-sm text-danger">
            {error && (
              <p id="login-error" role="alert">
                {error}
              </p>
            )}
          </div>
        </div>
        <Button type="submit" variant="primary" className="-mt-3 py-[10px]!" disabled={busy || !password}>
          {busy ? '登录中…' : '登录'}
          <Icon name="right" />
        </Button>
      </form>
    </div>
  );
}
