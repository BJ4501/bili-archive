import { useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router';
import { logout } from '@/api/auth';
import { LOGIN_PATH } from '@/features/auth/model/navigation';
import { Button } from '@/shared/ui/primitives';

export default function TopBar() {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);

  async function onLogout(): Promise<void> {
    setBusy(true);
    try {
      await logout();
    } catch {
      // the session cookie is dropped server-side; go to login regardless
    } finally {
      setBusy(false);
      await navigate(LOGIN_PATH);
    }
  }

  const navClass = ({ isActive }: { isActive: boolean }) =>
    `relative flex items-center px-3 transition-colors hover:no-underline narrow:px-2 ${
      isActive
        ? 'active font-medium text-accent after:absolute after:-bottom-px after:left-3 after:right-3 after:h-[2px] after:rounded-[1px] after:bg-accent narrow:after:left-2 narrow:after:right-2'
        : 'text-muted hover:text-content'
    }`;

  return (
    <header className="topbar sticky top-0 z-10 flex h-14 items-center gap-8 border-b border-border bg-surface px-8 narrow:gap-4 narrow:px-4">
      <Link
        to="/"
        className="brand inline-flex items-center gap-2 text-lg font-medium tracking-[.2px] text-content hover:text-content hover:no-underline"
      >
        Bili-Archive
      </Link>
      <nav className="topnav flex flex-1 gap-2 self-stretch">
        <NavLink to="/" end className={navClass}>
          库
        </NavLink>
        <NavLink to="/search" className={navClass}>
          搜索
        </NavLink>
        <NavLink to="/admin" className={navClass}>
          管理
        </NavLink>
      </nav>
      <Button
        variant="link"
        className="border-0! px-3! py-1! enabled:hover:bg-surface-hover"
        disabled={busy}
        onClick={onLogout}
      >
        退出
      </Button>
    </header>
  );
}
