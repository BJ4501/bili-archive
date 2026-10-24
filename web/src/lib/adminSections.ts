// Admin sub-pages shared by the router (child routes) and AdminLayout (nav links).
// Kept out of router.ts so AdminLayout does not import the router module it is loaded from.
export const ADMIN_SECTIONS = [
  { path: 'stats', title: '统计', component: () => import('../views/admin/StatsView.vue') },
  { path: 'account', title: '账号', component: () => import('../views/admin/AccountView.vue') },
  { path: 'folders', title: '收藏夹', component: () => import('../views/admin/FoldersView.vue') },
  { path: 'exclusions', title: '不再同步', component: () => import('../views/admin/ExclusionsView.vue') },
  { path: 'jobs', title: '任务队列', component: () => import('../views/admin/JobsView.vue') },
  { path: 'logs', title: '日志', component: () => import('../views/admin/LogsView.vue') },
  { path: 'settings', title: '设置', component: () => import('../views/admin/SettingsView.vue') },
  { path: 'tokens', title: '脚本 Token', component: () => import('../views/admin/TokensView.vue') },
] as const
