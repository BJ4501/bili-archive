// Admin sub-pages shared by the router (child routes) and AdminLayout (nav links).
// Kept out of router.tsx so AdminLayout does not import the router module it is loaded from.
export const ADMIN_SECTIONS = [
  { path: 'stats', title: '统计', load: () => import('@/features/admin/pages/StatsPage') },
  { path: 'account', title: '账号', load: () => import('@/features/admin/pages/AccountPage') },
  { path: 'folders', title: '收藏夹', load: () => import('@/features/admin/pages/FoldersPage') },
  { path: 'exclusions', title: '不再同步', load: () => import('@/features/admin/pages/ExclusionsPage') },
  { path: 'jobs', title: '任务队列', load: () => import('@/features/admin/pages/JobsPage') },
  { path: 'logs', title: '日志', load: () => import('@/features/admin/pages/LogsPage') },
  { path: 'settings', title: '设置', load: () => import('@/features/admin/pages/SettingsPage') },
  { path: 'tokens', title: '脚本 Token', load: () => import('@/features/admin/pages/TokensPage') },
] as const;
