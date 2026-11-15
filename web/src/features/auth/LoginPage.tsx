import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { login } from '@/api/auth';
import { describeError } from '@/shared/lib/errors';
import { Button, Input, cardClass } from '@/shared/ui/primitives';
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
    <form className={`login ${cardClass} mx-auto mt-[14vh] flex max-w-[380px] flex-col gap-4 p-8!`} onSubmit={submit}>
      <h1 className="mb-2 flex items-center gap-2 before:size-2 before:rounded-full before:bg-pink">Bili-Archive</h1>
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
      </Button>
    </form>
  );
}
