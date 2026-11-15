import { Outlet, useMatches } from 'react-router';
import TopBar from './layouts/TopBar';

/** 公共路由复用页面容器，但不展示需要登录后操作的导航栏。 */
export default function App() {
  const publicRoute = useMatches().some((match) => (match.handle as { public?: boolean } | undefined)?.public);

  return (
    <>
      {!publicRoute && <TopBar />}
      <main className="page mx-auto max-w-[1360px] px-8 pt-6 pb-8 narrow:p-4">
        <Outlet />
      </main>
    </>
  );
}
