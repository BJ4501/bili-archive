import { expect, openLoggedIn, test } from './fixtures';

test('desktop sidebar expands the workspace and keeps its state across navigation', async ({ page, seed }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLoggedIn(page, seed.password, '/');
  const sidebar = page.getByRole('complementary', { name: '侧边导航' });
  const workspace = page.locator('main');
  const original = (await workspace.boundingBox())!;

  await page.getByRole('button', { name: '收起侧栏' }).click();
  await expect(sidebar).toBeHidden();
  await expect.poll(async () => (await workspace.boundingBox())!.width).toBeGreaterThan(original.width);
  await page.getByRole('link', { name: '查看任务', exact: true }).click();
  await expect(page).toHaveURL('/admin/jobs');
  await expect(sidebar).toBeHidden();

  await page.getByRole('button', { name: '展开侧栏' }).click();
  await expect(sidebar).toBeVisible();
  await sidebar.getByRole('link', { name: '视频库', exact: true }).click();
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('banner').getByRole('link', { name: '管理', exact: true })).toHaveCount(0);
});

test('mobile drawer closes on navigation, Escape and backdrop and responds to resizing', async ({ page, seed }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openLoggedIn(page, seed.password, '/');
  const sidebar = page.locator('#app-sidebar');
  await expect(sidebar).toBeHidden();
  await page.getByRole('button', { name: '展开侧栏' }).click();
  await expect(sidebar).toBeVisible();
  await sidebar.getByRole('link', { name: '收藏夹', exact: true }).click();
  await expect(page).toHaveURL('/admin/folders');
  await expect(sidebar).toBeHidden();
  await page.getByRole('button', { name: '展开侧栏' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: '展开侧栏' })).toBeFocused();
  await page.getByRole('button', { name: '展开侧栏' }).click();
  await page.getByRole('button', { name: '关闭导航遮罩' }).click({ position: { x: 380, y: 200 } });
  await expect(sidebar).toBeHidden();
  await page.getByRole('button', { name: '展开侧栏' }).click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(sidebar).toBeVisible();
  await expect(page.getByRole('button', { name: '关闭导航遮罩' })).toBeHidden();
});

test('global search uses existing video filters and content search routes', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/?folder=1001&sort=duration');
  const search = page.getByRole('search', { name: '全局搜索', exact: true });
  await search.getByRole('searchbox').fill('演示视频');
  await search.getByRole('searchbox').press('Enter');
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === '/' && url.searchParams.get('folder') === '1001' && url.searchParams.get('q') === '演示视频',
  );
  await search.getByRole('combobox', { name: '搜索范围' }).selectOption('danmaku');
  await search.getByRole('searchbox').fill('彩虹桥');
  await search.getByRole('searchbox').press('Enter');
  await expect(page).toHaveURL('/search?type=danmaku&q=%E5%BD%A9%E8%99%B9%E6%A1%A5');
  await expect(page.getByRole('list', { name: '搜索结果' })).toContainText('彩虹桥打卡');
  await search.getByRole('combobox', { name: '搜索范围' }).selectOption('comment');
  await search.getByRole('searchbox').press('Enter');
  await expect(page).toHaveURL('/search?type=comment&q=%E5%BD%A9%E8%99%B9%E6%A1%A5');
  await expect(page.getByRole('list', { name: '搜索结果' })).toContainText('彩虹桥下的第一条评论');
});

test('page jump validates input, follows URL navigation and resets with filters', async ({ page, seed }) => {
  await page.route('**/api/videos?*', async (route) => {
    const url = new URL(route.request().url());
    const requestedPage = Number(url.searchParams.get('page') ?? 1);
    const total = url.searchParams.has('folder') ? 1 : 90;
    url.searchParams.set('page', '1');
    const response = await route.fetch({ url: url.href });
    if (!response.ok()) return route.fulfill({ response });
    await route.fulfill({ response, json: { ...(await response.json()), total, page: requestedPage } });
  });
  await openLoggedIn(page, seed.password, '/');
  const pager = page.getByRole('navigation', { name: '分页', exact: true });
  const input = pager.getByRole('textbox', { name: '跳转页码' });

  for (const value of ['', '0', '4', '1.5', 'abc']) {
    await input.fill(value);
    await pager.getByRole('button', { name: '跳转', exact: true }).click();
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await expect(page).toHaveURL('/');
  }
  await input.fill('3');
  await input.press('Enter');
  await expect(page).toHaveURL('/?page=3');
  await expect(pager.getByRole('button', { name: '第 3 页', exact: true })).toHaveAttribute('aria-current', 'page');
  await pager.getByRole('button', { name: '上一页', exact: true }).click();
  await expect(page).toHaveURL('/?page=2');
  await expect(input).toHaveValue('2');
  await page.getByRole('button', { name: '筛选', exact: true }).click();
  await page.getByRole('combobox', { name: '收藏夹', exact: true }).selectOption('1001');
  await expect(page).toHaveURL('/?folder=1001');
  await expect(pager).toHaveCount(0);
});

test('watch drawer preserves the player instance and mobile settings stay accessible', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, `/watch/${seed.videos.main}`);
  const video = page.locator('.player video');
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThanOrEqual(2);
  await video.evaluate((element: HTMLVideoElement) => {
    element.currentTime = 1.5;
    element.dataset.uiCheck = 'same';
  });
  await page.getByRole('button', { name: '展开侧栏' }).click();
  await page.keyboard.press('Escape');
  await expect(video).toHaveAttribute('data-ui-check', 'same');
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeCloseTo(1.5, 1);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '播放器设置' }).click();
  await page.getByRole('button', { name: '弹幕设置', exact: true }).click();
  const settings = page.getByRole('form', { name: '弹幕设置' });
  await expect(settings).toBeVisible();
  await page.screenshot({ path: 'test-results/watch-dm.jpg', quality: 92 });
  await settings.getByLabel(/屏蔽词/).fill('移动端设置');
  await settings.getByLabel(/屏蔽词/).press('Tab');
  await page.getByRole('button', { name: '关闭设置' }).click();
  await expect(settings).toBeHidden();
  await expect(video).toHaveAttribute('data-ui-check', 'same');
});

test('library view switching preserves results and status tabs retain folder filters', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/?folder=1002');
  const cards = page.locator('.video-card');
  await expect(cards).toHaveCount(2);
  await page.getByRole('button', { name: '列表视图' }).click();
  await expect(page.getByRole('button', { name: '列表视图' })).toHaveAttribute('aria-pressed', 'true');
  await expect(cards).toHaveCount(2);
  await page.getByRole('button', { name: '已归档', exact: true }).click();
  await expect(page).toHaveURL('/?folder=1002&archive_status=complete');
  await expect(cards).toHaveCount(1);
  await page.getByRole('button', { name: '全部视频', exact: true }).click();
  await expect(page).toHaveURL('/?folder=1002');
  await expect(cards).toHaveCount(2);
});

test('appearance follows the system unless light or dark mode is selected', async ({ page, seed }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openLoggedIn(page, seed.password, '/admin/settings');
  const mode = page.locator('input[name=appearance]:checked');
  const root = page.locator('html');
  await expect(mode).toHaveValue('system');
  await expect(root).toHaveCSS('color-scheme', 'light');
  const light = await root.evaluate((element) => getComputedStyle(element).backgroundColor);

  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(root).toHaveCSS('color-scheme', 'dark');
  const dark = await root.evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(dark).not.toBe(light);

  await page.getByRole('radio', { name: '浅色' }).check();
  await expect(root).toHaveCSS('color-scheme', 'light');
  await expect(root).toHaveCSS('background-color', light);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.getByRole('radio', { name: '深色' }).check();
  await expect(root).toHaveCSS('color-scheme', 'dark');
  await expect(root).toHaveCSS('background-color', dark);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(root).toHaveCSS('color-scheme', 'dark');

  await page.getByRole('radio', { name: '跟随系统' }).check();
  await expect(root).toHaveCSS('color-scheme', 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(root).toHaveCSS('color-scheme', 'dark');
  await page.reload();
  await expect(mode).toHaveValue('system');
  await expect(root).toHaveCSS('color-scheme', 'dark');
});

test('appearance persists across navigation, reload and login without changing server settings', async ({
  page,
  seed,
}) => {
  const writes: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/settings' && request.method() !== 'GET')
      writes.push(request.method());
  });
  await page.emulateMedia({ colorScheme: 'light' });
  await openLoggedIn(page, seed.password, '/admin/settings');
  const mode = page.locator('input[name=appearance]:checked');
  const root = page.locator('html');
  await page.getByRole('radio', { name: '深色' }).check();
  await expect(root).toHaveCSS('color-scheme', 'dark');

  const navigation = page.getByRole('navigation', { name: '主导航' });
  await navigation.getByRole('link', { name: '视频库', exact: true }).click();
  await expect(page.getByRole('heading', { name: '视频库', exact: true })).toBeVisible();
  await expect(root).toHaveCSS('color-scheme', 'dark');
  await page.reload();
  await expect(page.getByRole('heading', { name: '视频库', exact: true })).toBeVisible();
  await expect(root).toHaveCSS('color-scheme', 'dark');
  await navigation.getByRole('link', { name: '设置', exact: true }).click();
  await expect(mode).toHaveValue('dark');

  await page.getByRole('button', { name: '退出', exact: true }).click();
  await expect(page.getByRole('heading', { name: '管理员登录' })).toBeVisible();
  await expect(root).toHaveCSS('color-scheme', 'dark');
  await page.reload();
  await expect(page.getByLabel('管理员密码')).toBeVisible();
  await expect(root).toHaveCSS('color-scheme', 'dark');
  await page.getByLabel('管理员密码').fill(seed.password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await navigation.getByRole('link', { name: '设置', exact: true }).click();
  await expect(mode).toHaveValue('dark');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.getByRole('radio', { name: '浅色' }).check();
  await page.reload();
  await expect(mode).toHaveValue('light');
  await expect(root).toHaveCSS('color-scheme', 'light');
  expect(writes).toEqual([]);
});

test('appearance still switches when browser storage is unavailable', async ({ page, seed }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('Storage disabled', 'SecurityError');
      },
    });
  });
  await page.emulateMedia({ colorScheme: 'light' });
  await openLoggedIn(page, seed.password, '/admin/settings');
  const mode = page.locator('input[name=appearance]:checked');
  await expect(mode).toHaveValue('system');
  await page.getByRole('radio', { name: '深色' }).check();
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark');
  await expect(page.getByRole('alert')).toHaveText('已切换主题，但无法保存到当前浏览器。');
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '视频库', exact: true }).click();
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '设置', exact: true }).click();
  await expect(mode).toHaveValue('dark');
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`pages fit desktop and mobile in ${colorScheme} mode`, async ({ page, seed }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await openLoggedIn(page, seed.password, '/');
    const routes = [
      '/',
      '/search',
      `/watch/${seed.videos.main}`,
      ...['stats', 'folders', 'jobs', 'account', 'exclusions', 'settings', 'tokens', 'logs'].map(
        (section) => `/admin/${section}`,
      ),
      '/login',
    ];
    for (const width of [1440, 1024, 761, 760, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      for (const route of routes) {
        await page.goto(route);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth), {
            message: `${route} at ${width}px (${colorScheme})`,
          })
          .toBeLessThanOrEqual(width);
      }
    }
    expect(errors).toEqual([]);
  });
}

test('compact sidebar fits a 720px screen and remembers desktop collapse', async ({ page, seed }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openLoggedIn(page, seed.password, '/');
  const nav = page.getByRole('navigation', { name: '主导航' });
  await expect(nav.getByRole('link', { name: '脚本 Token' })).toBeInViewport({ ratio: 1 });
  expect(await nav.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: '收起侧栏' }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: '展开侧栏' })).toBeVisible();
});
