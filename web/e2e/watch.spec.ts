import { expect, openLoggedIn, test } from './fixtures';

test('library card opens the detail page with metadata, pages and revisions', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/');
  await page.getByRole('link', { name: '演示视频：多P与换源' }).click();
  await expect(page).toHaveURL(`/watch/${seed.videos.main}`);

  await expect(page.getByRole('heading', { level: 1 })).toHaveText('演示视频：多P与换源');
  await expect(page.locator('.desc')).toHaveText('第一行简介\n第二行简介');
  await expect(page.getByRole('list', { name: '标签' }).getByRole('listitem')).toHaveText(['演示', '测试']);
  await expect(page.getByRole('link', { name: `${seed.videos.main} 原链接` })).toHaveAttribute(
    'href',
    `https://www.bilibili.com/video/${seed.videos.main}`,
  );
  await page.getByRole('button', { name: '归档详情' }).click();
  await expect(page.locator('.stats')).toContainText('播放1501');
  await expect(page.locator('.invalid-banner')).toHaveCount(0);
  await expect(page.getByText('收藏夹：')).toContainText('默认收藏夹');

  const pages = page.locator('.episodes');
  await expect(pages.getByRole('link', { name: 'P1 正片' })).toHaveAttribute('aria-current', 'page');
  await expect(pages).toContainText('720P HEVC');
  await pages.locator('summary').click();
  await expect(pages).toContainText(`P1 旧版本 · CID ${seed.cids.main_p1_old}`);
  await pages.getByRole('link', { name: 'P2 长视频' }).click();
  await expect(page).toHaveURL(`/watch/${seed.videos.main}?p=2`);
  await expect(pages.getByRole('link', { name: 'P2 长视频' })).toHaveAttribute('aria-current', 'page');

  await page.getByRole('button', { name: '变更记录' }).click();
  const revisions = page.getByRole('table');
  await expect(revisions.getByRole('row')).toHaveCount(3);
  await expect(revisions).toContainText('演示视频（旧标题）');

  await page.getByRole('link', { name: '演示UP主' }).first().click();
  await expect(page).toHaveURL('/?up=9001');
});

test('watch renders archived Bilibili tag objects and legacy string tags as text', async ({ page, seed }) => {
  await page.route(`**/api/videos/${seed.videos.main}`, async (route) => {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    await route.fulfill({
      response,
      json: {
        ...(await response.json()),
        tags: [
          { tag_id: 1, tag_name: 'B 站对象标签', cover: '', content: '' },
          '旧版字符串标签',
          { tag_id: 2, tag_name: seed.xss, cover: '', content: '' },
        ],
      },
    });
  });
  await openLoggedIn(page, seed.password, `/watch/${seed.videos.main}`);
  const tags = page.getByRole('list', { name: '标签', exact: true });
  await expect(tags.getByRole('listitem')).toHaveText(['B 站对象标签', '旧版字符串标签', seed.xss]);
  await expect(tags.locator('img')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('演示视频：多P与换源');
  await expect(page.locator('.player video')).toBeVisible();
});

test('invalid video shows the failure banner and renders injected UGC as text', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, `/watch/${seed.videos.deleted}`);
  await expect(page.locator('.invalid-banner')).toHaveText(/B 站上已失效（已删除）/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`已删除视频${seed.xss}`);
  await expect(page.getByRole('link', { name: `坏UP${seed.xss}` })).toBeVisible();
  await expect(page.locator('.desc')).toHaveText(`简介里有注入${seed.xss}`);
  await expect(page.getByRole('link', { name: `P1 P1${seed.xss}` })).toBeVisible();
  await expect(page.locator('main img')).toHaveCount(0);
});

test('re-download and rescue enqueue jobs', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, `/watch/${seed.videos.invisible}`);
  await page.getByRole('button', { name: '更多操作' }).click();
  await page.getByRole('button', { name: '重新下载' }).click();
  await expect(page.getByRole('status').filter({ hasText: '下载' })).toHaveText(/^已加入下载队列（任务 #\d+）$/);
  await page.getByRole('button', { name: '重新下载' }).click();
  await expect(page.getByRole('status').filter({ hasText: '下载' })).toHaveText(/^下载任务已在队列中/);
  await page.getByRole('button', { name: '抢救' }).click();
  await expect(page.getByRole('status').filter({ hasText: '抢救' })).toHaveText(/^已加入抢救队列（任务 #\d+）$/);
});

test('history backfill and full comment walk answer from the server', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, `/watch/${seed.videos.main}`);
  await page.getByRole('button', { name: '更多操作' }).click();
  await page.getByRole('button', { name: '全量评论' }).click();
  await expect(page.getByRole('status').filter({ hasText: '全量评论' })).toHaveText(
    /^(已加入全量评论队列|全量评论任务已在队列中)（任务 #\d+）$/,
  );
  await page.getByRole('button', { name: '回填历史弹幕' }).click();
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: '历史弹幕回填' })
      .or(page.getByRole('alert').filter({ hasText: /history/ })),
  ).toBeVisible();
});

test('delete asks for confirmation and removes the record and files', async ({ page, seed }) => {
  const bvid = seed.videos.disposable;
  await openLoggedIn(page, seed.password, `/watch/${bvid}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('用于删除测试的视频');

  const dialog = page.getByRole('dialog', { name: '删除归档' });
  await page.getByRole('button', { name: '更多操作' }).click();
  await page.getByRole('button', { name: '删除归档' }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('视频会进入「不再同步」列表');
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(dialog).toBeHidden();
  expect((await page.request.get(`/api/videos/${bvid}`)).status()).toBe(200);

  await page.getByRole('button', { name: '更多操作' }).click();
  await page.getByRole('button', { name: '删除归档' }).click();
  await dialog.getByLabel('同时删除已下载的文件').check();
  await dialog.getByRole('button', { name: '确认删除' }).click();
  await expect(page).toHaveURL('/');
  await expect(page.locator('.player video')).toHaveCount(0);
  await expect(page.getByRole('region', { name: '小窗播放器', exact: true })).toHaveCount(0);
  await expect(page.getByRole('article').filter({ hasText: '演示视频：多P与换源' })).toBeVisible();
  await expect(page.getByRole('article').filter({ hasText: '用于删除测试的视频' })).toHaveCount(0);

  expect((await page.request.get(`/api/videos/${bvid}`)).status()).toBe(404);
  expect((await page.request.get(`/media/covers/${bvid}?w=320`)).status()).toBe(404);
  await page.goto(`/watch/${bvid}`);
  await expect(page.getByRole('alert')).toHaveText('未找到');

  await page.goto('/admin/exclusions');
  const table = page.getByRole('table', { name: '不再同步列表' });
  const row = table.getByRole('row', { name: /用于删除测试的视频/ });
  await expect(row).toContainText(bvid);
  await row.getByRole('button', { name: '恢复同步' }).click();
  const restore = page.getByRole('dialog', { name: '恢复同步' });
  await expect(restore).toContainText('如果仍在监控的收藏夹中，将立即尝试重新归档');
  await restore.getByRole('button', { name: '取消', exact: true }).click();
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: '恢复同步' }).click();
  await restore.getByRole('button', { name: '恢复同步' }).click();
  await expect(page.getByRole('status').filter({ hasText: '移出不再同步列表' })).toContainText('用于删除测试的视频');
  await expect(page.getByText('暂无不再同步的视频')).toBeVisible();
});
test('responsive watch layout, settings and continuous playback', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/watch/' + seed.videos.main);
  const video = page.locator('.player video');
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(1);
  for (const width of [320, 390, 751, 1440]) {
    await page.setViewportSize({ width, height: width > 800 ? 900 : 844 });
    await expect(page.locator('.episodes')).toBeVisible();
    await page.screenshot({ path: 'test-results/watch-' + width + '.jpg', quality: 92, animations: 'disabled' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(await page.locator('.player-controls').evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(
      1,
    );
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: '弹幕设置' }).click();
  await page.getByRole('heading', { level: 1 }).click();
  await expect(page.getByRole('form', { name: '弹幕设置' })).toBeHidden();
  await page.getByRole('button', { name: '播放器设置' }).click();
  await page.screenshot({ path: 'test-results/watch-settings.jpg', quality: 92 });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: '播放器设置' })).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('button', { name: '网页全屏' }).click();
  await expect(page.getByRole('button', { name: '退出网页全屏' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('switch', { name: '自动连播' }).check();
  await page.getByRole('button', { name: '播放', exact: true }).click();
  await expect(page).toHaveURL('/watch/' + seed.videos.main + '?p=2', { timeout: 9000 });
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0);
});

test('watch at tablet width keeps a single header and unobstructed tabs', async ({ page, seed }) => {
  await page.setViewportSize({ width: 751, height: 844 });
  await openLoggedIn(page, seed.password, '/watch/' + seed.videos.main);
  await expect.poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(1);
  await expect(page.locator('.topbar')).toHaveCount(1);
  await expect(page.getByRole('button', { name: '数据趋势' })).toBeInViewport();
  await page.screenshot({ path: 'test-results/watch-751-direct.jpg', quality: 92 });
  await page.getByRole('button', { name: '数据趋势' }).click();
  await expect(page.getByRole('img', { name: /播放（/ })).toBeVisible();
  await page.getByRole('button', { name: '点赞' }).click();
  await page.getByRole('button', { name: '近 7 天' }).click();
  await expect(page.getByRole('img', { name: /点赞（/ })).toBeVisible();
  await page.locator('.stat-chart').screenshot({ path: 'test-results/watch-trend.jpg', quality: 92 });
});
