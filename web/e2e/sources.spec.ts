import { expect, openLoggedIn, test } from './fixtures';

test('subscription filters, validation, draft and settings', async ({ page, seed }) => {
  const subscriptions = ['城市漫游计划', '摄影入门 · 从构图到后期', '开源项目周刊'].map((title, i) => ({
    id: i + 1,
    title,
    mid: 123456 + i,
    kind: ['uploader', 'season', 'series'][i],
    remote_id: i,
    monitored: i !== 1,
    since: '2026-11-01T00:00:32Z',
    last_synced_at: i === 1 ? null : '2026-12-14T08:32:00Z',
    quality_policy: null,
    full_comment_mode: false,
    items: 36 - i * 9,
    item_count: 96 - i * 30,
  }));
  await openLoggedIn(page, seed.password, '/admin/subscriptions');
  await page.route('**/api/subscriptions', (route) => route.fulfill({ json: { logged_in: false, subscriptions } }));
  await page.route('**/api/subscriptions/1', (route) =>
    route.fulfill({ json: { ...subscriptions[0], quality_policy: 'max:720p' } }),
  );
  await page.reload();
  const list = page.getByRole('list', { name: '订阅列表' });
  await expect(list.getByRole('listitem')).toHaveCount(3);
  await page.screenshot({ animations: 'disabled', path: test.info().outputPath('subscriptions.png') });
  await page.getByLabel('订阅类型').selectOption('season');
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await page.getByRole('button', { name: /监控中/ }).click();
  await page.getByText('清除筛选').click();
  await page.getByLabel('搜索订阅').fill('123456');
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await page.getByLabel('搜索订阅').clear();
  const add = page.getByRole('button', { name: '添加订阅' });
  await add.click();
  const dialog = page.getByRole('dialog', { name: '添加订阅' });
  const input = dialog.getByLabel('UID 或链接');
  await expect(input).toBeFocused();
  await input.fill('abc');
  await expect(dialog.getByRole('alert')).toBeVisible();
  await input.fill('123456');
  await expect(dialog.getByRole('alert')).toContainText('已存在');
  await input.fill('https://space.bilibili.com/555/lists/9?type=series');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '添加订阅' })).toBeEnabled();
  await dialog.getByText('近 30 天').click();
  await page.screenshot({ animations: 'disabled', path: test.info().outputPath('add.png') });
  await dialog.getByText('取消').click();
  await page.getByRole('button', { name: '放弃修改' }).click();
  await add.click();
  await expect(input).toHaveValue('');
  await dialog.getByText('取消').click();
  await list.getByText('配置').first().click();
  await page.getByLabel('清晰度策略').selectOption('max:720p');
  await page.screenshot({ animations: 'disabled', path: test.info().outputPath('edit.png') });
  await page.getByRole('button', { name: '删除订阅' }).click();
  await page.getByRole('dialog', { name: '删除订阅' }).getByText('取消').click();
  const request = page.waitForRequest((r) => r.method() === 'PATCH');
  await page.getByText('保存修改').click();
  expect((await request).postDataJSON()).toEqual({ quality_policy: 'max:720p' });
  await expect(page.getByRole('status')).toContainText('已更新');
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 820 });
    await page.mouse.move(0, 0);
    await page.evaluate(() =>
      Promise.all(
        document
          .getAnimations()
          .filter((a) => a instanceof CSSTransition)
          .map((a) => a.finished.catch(() => {})),
      ),
    );
    await page.screenshot({
      animations: 'disabled',
      path: test.info().outputPath('subscriptions-' + width + '.png'),
      fullPage: true,
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test('exclusion search, clear and narrow layout', async ({ page, seed }) => {
  const records = ['雨天的街道 · 城市漫游第 12 期', '如何拍好一组风景照片', '十分钟了解开源软件'].map((title, i) => ({
    title,
    bvid: 'BV1xx411c7m' + i,
    aid: String(i + 1),
    created_at: '2026-12-1' + (4 - i) + 'T08:32:00Z',
  }));
  await openLoggedIn(page, seed.password, '/admin/exclusions');
  await page.route('**/api/sync-exclusions*', (route) => {
    const q = new URL(route.request().url()).searchParams.get('q') ?? '';
    const items = records.filter((r) => r.title.includes(q) || r.bvid.includes(q));
    return route.fulfill({ json: { items, total: items.length, page: 1, page_size: 30 } });
  });
  await page.reload();
  const table = page.getByRole('table', { name: '不再同步列表' });
  await expect(table).toBeVisible();
  await page.screenshot({ animations: 'disabled', path: test.info().outputPath('exclusions.png') });
  const search = page.getByLabel('标题或 BV 号');
  await search.fill('unknown');
  await expect(page).toHaveURL(/q=unknown/);
  await expect(page.getByText('没有匹配的视频')).toBeVisible();
  await search.clear();
  await expect(page).toHaveURL('/admin/exclusions');
  await expect(table).toBeVisible();
  await search.fill('风景');
  await search.press('Enter');
  await expect(table.getByRole('row')).toHaveCount(2);
  await search.clear();
  await expect(table.getByRole('row')).toHaveCount(4);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 820 });
    await page.mouse.move(0, 0);
    await page.evaluate(() =>
      Promise.all(
        document
          .getAnimations()
          .filter((a) => a instanceof CSSTransition)
          .map((a) => a.finished.catch(() => {})),
      ),
    );
    await page.screenshot({ animations: 'disabled', path: test.info().outputPath('exclusions-' + width + '.png') });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});
