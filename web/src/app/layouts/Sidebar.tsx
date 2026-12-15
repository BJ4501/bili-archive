import { useState, type Ref } from 'react';
import { NavLink, useNavigate } from 'react-router';

import { useGuardedAction } from '@/shared/ui/DraftGuard';
import { ConfirmDialog } from '@/shared/ui/Dialog';
import { logout } from '@/api/auth';
import { LOGIN_PATH } from '@/features/auth/model/navigation';
import Icon, { type IconName } from '@/shared/ui/Icon';
import { ADMIN_SECTIONS } from '../adminSections';

const icons: Record<(typeof ADMIN_SECTIONS)[number]['path'], IconName> = {
  stats: 'chart',
  account: 'account',
  folders: 'folder',
  subscriptions: 'bell',
  exclusions: 'exclude',
  jobs: 'download',
  logs: 'log',
  settings: 'settings',
  tokens: 'key',
};

export default function Sidebar({
  expanded,
  onNavigate,
  ref,
}: {
  expanded: boolean;
  onNavigate: () => void;
  ref: Ref<HTMLElement>;
}) {
  const navigate = useNavigate();
  const guard = useGuardedAction();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onLogout(): Promise<void> {
    setBusy(true);
    try {
      await logout();
    } catch {
      setFailed(true);
      return;
    } finally {
      setBusy(false);
    }
    await navigate(LOGIN_PATH, { replace: true });
  }

  const linkClass = ({ isActive }: { isActive: boolean }) => `side-link${isActive ? ' active' : ''}`;
  return (
    <aside ref={ref} id="app-sidebar" className="sidebar" aria-label="侧边导航" data-open={expanded} inert={!expanded}>
      <nav className="sidebar-nav" aria-label="主导航">
        <p className="nav-caption">我的收藏</p>
        <NavLink to="/" end className={linkClass} onClick={onNavigate}>
          <Icon name="library" />
          视频库
        </NavLink>
        <NavLink to="/search" className={linkClass} onClick={onNavigate}>
          <Icon name="search" />
          内容搜索
        </NavLink>
        <p className="nav-caption">归档管理</p>
        {ADMIN_SECTIONS.map((section) => (
          <NavLink key={section.path} to={`/admin/${section.path}`} className={linkClass} onClick={onNavigate}>
            <Icon name={icons[section.path]} />
            {section.title}
          </NavLink>
        ))}
      </nav>
      <div className="sidebar-footer">
        <button className="side-link" type="button" disabled={busy} onClick={() => guard(() => void onLogout())}>
          <Icon name="logout" />
          {busy ? '退出中…' : '退出'}
        </button>
      </div>
      <ConfirmDialog
        open={failed}
        title="退出失败"
        busy={busy}
        onClose={() => setFailed(false)}
        onConfirm={onLogout}
        cancelLabel="留在当前页"
        confirmLabel="重试退出"
      >
        未能确认退出，当前会话可能仍然有效。请检查网络后重试。
      </ConfirmDialog>
    </aside>
  );
}
