import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router'
import { LOGIN_PATH } from './lib/next'

export const ADMIN_SECTIONS = [
  { path: 'stats', title: '统计', component: () => import('./views/admin/StatsView.vue') },
  { path: 'account', title: '账号', component: () => import('./views/admin/AccountView.vue') },
  { path: 'folders', title: '收藏夹', component: () => import('./views/admin/FoldersView.vue') },
  { path: 'exclusions', title: '不再同步', component: () => import('./views/admin/ExclusionsView.vue') },
  { path: 'jobs', title: '任务队列', component: () => import('./views/admin/JobsView.vue') },
  { path: 'logs', title: '日志', component: () => import('./views/admin/LogsView.vue') },
  { path: 'settings', title: '设置', component: () => import('./views/admin/SettingsView.vue') },
  { path: 'tokens', title: '脚本 Token', component: () => import('./views/admin/TokensView.vue') },
] as const

const routes: RouteRecordRaw[] = [
  { path: '/', name: 'library', component: () => import('./views/LibraryView.vue') },
  {
    path: '/watch/:bvid',
    name: 'watch',
    component: () => import('./views/WatchView.vue'),
    props: true,
  },
  { path: '/search', name: 'search', component: () => import('./views/SearchView.vue') },
  {
    path: '/admin',
    component: () => import('./views/AdminLayout.vue'),
    children: [
      { path: '', name: 'admin', redirect: { name: 'admin-stats' } },
      ...ADMIN_SECTIONS.map((s) => ({
        path: s.path,
        name: `admin-${s.path}`,
        component: s.component,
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
