import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router/dom';
import { setUnauthorizedHandler } from './api/client';
import { loginLocation } from './features/auth/model/navigation';
import { router } from './app/router';
import './app/styles/index.css';

let redirecting = false;
setUnauthorizedHandler((expired) => {
  const { location, matches } = router.state;
  // 公共页面自行处理认证错误，避免在登录页反复跳转。
  if (redirecting || matches.some((match) => (match.route.handle as { public?: boolean } | undefined)?.public)) return;

  redirecting = true;
  void router
    .navigate(loginLocation(`${location.pathname}${location.search}${location.hash}`), {
      replace: true,
      state: { expired },
    })
    .finally(() => {
      redirecting = false;
    });
});

createRoot(document.getElementById('app')!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
