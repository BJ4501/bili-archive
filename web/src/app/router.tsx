import type { ComponentType } from 'react';
import { createBrowserRouter, Navigate, useLocation } from 'react-router';
import { LOGIN_PATH } from '@/features/auth/model/navigation';
import StatusMessage from '@/shared/ui/StatusMessage';
import App from './App';
import AdminLayout from './layouts/AdminLayout';
import { ADMIN_SECTIONS } from './adminSections';

const page = (load: () => Promise<{ default: ComponentType }>) => async () => ({ Component: (await load()).default });

function AdminIndex() {
  const { search, hash } = useLocation();

  return <Navigate to={{ pathname: '/admin/stats', search, hash }} replace />;
}

/** 按页面延迟加载；public 标记同时控制导航栏和 401 跳转，并不代替服务端鉴权。 */
export const router = createBrowserRouter([
  {
    Component: App,
    HydrateFallback: () => (
      <main className="mx-auto max-w-[1360px] p-8">
        <StatusMessage loading />
      </main>
    ),
    children: [
      { index: true, lazy: page(() => import('@/features/library/LibraryPage')) },
      { path: '/watch/:bvid', lazy: page(() => import('@/features/watch/WatchPage')) },
      { path: '/search', lazy: page(() => import('@/features/search/SearchPage')) },
      {
        path: '/admin',
        Component: AdminLayout,
        children: [
          { index: true, Component: AdminIndex },
          ...ADMIN_SECTIONS.map((section) => ({
            path: section.path,
            lazy: page(section.load),
            handle: { title: section.title },
          })),
        ],
      },
      { path: LOGIN_PATH, lazy: page(() => import('@/features/auth/LoginPage')), handle: { public: true } },
      { path: '*', lazy: page(() => import('./pages/NotFoundPage')) },
    ],
  },
]);
