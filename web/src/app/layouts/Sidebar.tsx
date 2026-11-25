import type { Ref } from 'react';
import { Link, NavLink } from 'react-router';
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
      <Link className="sidebar-note" to="/admin/stats" onClick={onNavigate}>
        <Icon name="archive" />
        <div>
          <strong>本地归档</strong>
          <span>存储与运行状态</span>
        </div>
      </Link>
    </aside>
  );
}
