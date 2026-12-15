import { expect, expectLoginRedirect, loginAs, test } from './fixtures';

test('login redirects back to the watch page and logout returns to login', async ({ page, seed }) => {
  const bvid = seed.videos.main;
  const watch = `/watch/${bvid}`;

  await page.goto(watch);
  await expectLoginRedirect(page, watch);
  await expect(page.getByRole('banner')).toHaveCount(0);

  await loginAs(page, 'wrong-password');
  await expect(page.getByRole('alert')).toHaveText('密码错误');

  await loginAs(page, seed.password);
  await expect(page).toHaveURL(watch);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('演示视频：多P与换源');

  await expect(page.getByRole('banner').getByRole('button', { name: '退出' })).toHaveCount(0);
  await page.getByRole('button', { name: '展开侧栏' }).click();
  const sidebar = page.getByRole('complementary', { name: '侧边导航' });
  await expect(sidebar.locator('a[href="/admin/stats"]')).toHaveCount(1);
  await sidebar.getByRole('button', { name: '退出', exact: true }).click();
  await expect(page).toHaveURL('/login');

  await page.goto(watch);
  await expectLoginRedirect(page, watch);
});

test('sidebar navigation and UGC rendered as text', async ({ page, seed }) => {
  await page.goto('/');
  await expect(page).toHaveURL('/login');
  await loginAs(page, seed.password);
  await expect(page).toHaveURL('/');

  const injected = page.getByRole('link', { name: `已删除视频${seed.xss}` });
  await expect(injected).toBeVisible();
  for (const src of await page.locator('main img').evaluateAll((imgs) => imgs.map((i) => i.getAttribute('src')))) {
    expect(src).toMatch(/^\/media\/covers\/BV\w+\?w=320$/);
  }
  await injected.click();
  await expect(page).toHaveURL(`/watch/${seed.videos.deleted}`);
  await expect(page.getByText(`简介里有注入${seed.xss}`)).toBeVisible();

  await page.getByRole('button', { name: '展开侧栏' }).click();
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '统计', exact: true }).click();
  await expect(page).toHaveURL('/admin/stats');
  await expect(page.getByRole('heading', { name: '统计', exact: true })).toBeVisible();
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '任务队列', exact: true }).click();
  await expect(page).toHaveURL('/admin/jobs');
  await expect(page.getByRole('heading', { name: '任务队列' })).toBeVisible();

  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '视频库', exact: true }).click();
  await expect(page).toHaveURL('/');
});

test('backend keeps JSON 404 for unknown API paths and serves the SPA elsewhere', async ({ request }) => {
  const api = await request.get('/api/nope');
  expect(api.status()).toBe(404);
  expect(await api.json()).toEqual({ detail: 'Not Found' });
  expect((await request.get('/assets/missing.js')).status()).toBe(404);
  const spa = await request.get('/admin/logs');
  expect(spa.status()).toBe(200);
  expect(await spa.text()).toContain('<div id="app">');
});

test('unknown SPA route shows not found page', async ({ page, seed }) => {
  await page.goto('/login');
  await loginAs(page, seed.password);
  await page.goto('/no/such/page');
  await expect(page.getByRole('heading', { name: '页面不存在' })).toBeVisible();
});
