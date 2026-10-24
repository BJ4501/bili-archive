import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router'
import { ADMIN_SECTIONS } from './lib/adminSections'
import { LOGIN_PATH } from './lib/next'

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
