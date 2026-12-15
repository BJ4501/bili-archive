import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Outlet, useLocation, useMatch, useMatches } from 'react-router';
import PlaybackProvider from '@/features/watch/player/PlaybackProvider';
import PersistentPlayer from '@/features/watch/player/PersistentPlayer';
import TopBar from './layouts/TopBar';
import Sidebar from './layouts/Sidebar';
import { DraftProvider } from '@/shared/ui/DraftGuard';
import { ToastProvider } from '@/shared/ui/Toast';
import '@/shared/ui/feedback.css';
import { initializeTheme } from './theme';

/** 公共路由复用页面容器，但不展示需要登录后操作的导航栏。 */
export default function App() {
  const publicRoute = useMatches().some((match) => (match.handle as { public?: boolean } | undefined)?.public);
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem('bili-archive.sidebar-collapsed') === 'true';
    } catch {
      return false;
    }
  });
  function toggleSidebar() {
    if (drawer) {
      setDrawerOpen((value) => !value);
      return;
    }
    setCollapsed(!collapsed);
    try {
      localStorage.setItem('bili-archive.sidebar-collapsed', String(!collapsed));
    } catch {
      return;
    }
  }
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [mobile, setMobile] = useState(() => window.matchMedia('(max-width: 760px)').matches);
  const toggle = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const watch = useMatch('/watch/:bvid') !== null;
  const drawer = mobile || watch;
  const expanded = !publicRoute && (drawer ? drawerOpen : !collapsed);

  useLayoutEffect(initializeTheme, []);
  useLayoutEffect(() => {
    if (expanded) sidebar.current?.querySelector('.side-link.active')?.scrollIntoView({ block: 'nearest' });
  }, [expanded, location.pathname]);

  useEffect(() => {
    const query = window.matchMedia('(max-width: 760px)');
    const change = () => {
      setMobile(query.matches);
      setDrawerOpen(false);
    };
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);

  useEffect(() => setDrawerOpen(false), [location.key]);
  useEffect(() => {
    if (!expanded && sidebar.current?.contains(document.activeElement)) toggle.current?.focus();
  }, [expanded]);
  useEffect(() => {
    if (!drawer || !expanded) return;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('dialog[open]')) return;
      setDrawerOpen(false);
      toggle.current?.focus();
    };
    window.addEventListener('keydown', escape);
    return () => {
      document.body.style.overflow = overflow;
      window.removeEventListener('keydown', escape);
    };
  }, [drawer, expanded]);

  return (
    <ToastProvider key={publicRoute ? 'public' : 'private'}>
      <DraftProvider>
        <PlaybackProvider>
          <div
            className="app-shell"
            data-collapsed={collapsed}
            data-drawer={drawer}
            data-public={publicRoute}
            data-watch={watch}
          >
            <a className="skip-link" href="#page-content">
              跳至内容
            </a>
            {!publicRoute && (
              <>
                <TopBar expanded={expanded} toggleRef={toggle} onToggle={toggleSidebar} />
                <Sidebar ref={sidebar} expanded={expanded} onNavigate={() => setDrawerOpen(false)} />
                {drawer && expanded && (
                  <button
                    className="menu-backdrop"
                    type="button"
                    aria-label="关闭导航遮罩"
                    tabIndex={-1}
                    onClick={() => {
                      setDrawerOpen(false);
                      toggle.current?.focus();
                    }}
                  />
                )}
              </>
            )}
            <div className="shell-workspace">
              <main
                id="page-content"
                className={`page${watch ? ' watch-layout' : ''}`}
                tabIndex={-1}
                inert={drawer && expanded}
              >
                <PersistentPlayer />
                <Outlet />
              </main>
            </div>
          </div>
        </PlaybackProvider>
      </DraftProvider>
    </ToastProvider>
  );
}
