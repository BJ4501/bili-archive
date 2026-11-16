import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { login } from '@/api/auth';
import { describeError } from '@/shared/lib/errors';
import { Button, Input, cardClass } from '@/shared/ui/primitives';
import Brand from '@/shared/ui/Brand';
import ArchiveArt from '@/shared/ui/ArchiveArt';
import Icon from '@/shared/ui/Icon';
import { safeNext } from './model/navigation';

/** 区分密码错误与请求故障，登录成功后仅跳转到校验过的站内地址。 */
export default function LoginPage() {
  const navigate = useNavigate();
  const [query] = useSearchParams();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!password || busy) return;

    setBusy(true);
    setError(null);

    try {
      if (await login(password)) await navigate(safeNext(query.get('next')), { replace: true });
      else setError('密码错误');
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
          <h1>管理员登录</h1>
          <p>Bili-Archive</p>
        </div>
        <label className="flex flex-col gap-2 text-muted">
          管理员密码
          <Input
            value={password}
            onChange={(event) => setPassword(event.currentTarget.value)}
            className="py-[9px]!"
            type="password"
            name="password"
            autoComplete="current-password"
            autoFocus
            required
          />
        </label>
        {error && (
          <p className="notice error text-danger" role="alert">
            {error}
          </p>
        )}
        <Button type="submit" variant="primary" className="mt-2 py-[9px]!" disabled={busy || !password}>
          登录
          <Icon name="right" />
        </Button>
      </form>
    </div>
  );
}
