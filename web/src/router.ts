import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router'
import { LOGIN_PATH } from './lib/next'

export const ADMIN_SECTIONS = [
  { path: 'account', title: '账号' },
  { path: 'folders', title: '收藏夹' },
  { path: 'jobs', title: '任务队列' },
  { path: 'logs', title: '日志' },
  { path: 'settings', title: '设置' },
  { path: 'tokens', title: '脚本 Token' },
] as const

const routes: RouteRecordRaw[] = [
  { path: '/', name: 'library', component: () => import('./views/LibraryView.vue') },
  {
    path: '/watch/:bvid',
    name: 'watch',
    component: () => import('./views/WatchView.vue'),
    props: true,
  },
  {
    path: '/admin',
    component: () => import('./views/AdminLayout.vue'),
    children: [
      { path: '', name: 'admin', component: () => import('./views/admin/OverviewView.vue') },
      ...ADMIN_SECTIONS.map((s) => ({
        path: s.path,
        name: `admin-${s.path}`,
        component: () => import('./views/admin/PlaceholderView.vue'),
        meta: { title: s.title },
      })),
    ],
  },
  {
    path: LOGIN_PATH,
    name: 'login',
    component: () => import('./views/LoginView.vue'),
    meta: { public: true },
  },
  { path: '/:pathMatch(.*)*', name: 'not-found', component: () => import('./views/NotFoundView.vue') },
]

export const router = createRouter({ history: createWebHistory(), routes })

declare module 'vue-router' {
  interface RouteMeta {
    public?: boolean
    title?: string
  }
}
