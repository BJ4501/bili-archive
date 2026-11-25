/** 路由与侧栏共用的后台页面定义；独立存放，避免布局反向导入路由形成循环依赖。 */
export const ADMIN_SECTIONS = [
  { path: 'stats', title: '统计', load: () => import('@/features/admin/pages/StatsPage') },
  { path: 'account', title: '账号', load: () => import('@/features/admin/pages/AccountPage') },
  { path: 'folders', title: '收藏夹', load: () => import('@/features/admin/pages/FoldersPage') },
  { path: 'subscriptions', title: '订阅', load: () => import('@/features/admin/pages/SubscriptionsPage') },
  { path: 'exclusions', title: '不再同步', load: () => import('@/features/admin/pages/ExclusionsPage') },
  { path: 'jobs', title: '任务队列', load: () => import('@/features/admin/pages/JobsPage') },
  { path: 'logs', title: '日志', load: () => import('@/features/admin/pages/LogsPage') },
  { path: 'settings', title: '设置', load: () => import('@/features/admin/pages/SettingsPage') },
  { path: 'tokens', title: '脚本 Token', load: () => import('@/features/admin/pages/TokensPage') },
] as const;
