import { Outlet, useMatches } from 'react-router';
import TopBar from './layouts/TopBar';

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
