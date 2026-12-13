import type { Page } from '@playwright/test';
import { expect, openLoggedIn, test } from './fixtures';

const TITLES = {
  main: '演示视频：多P与换源',
  invisible: '仅自己可见的视频',
  pending: '等待下载的视频',
};

const cards = (page: Page) => page.getByRole('article');
const card = (page: Page, title: string) => cards(page).filter({ hasText: title });

test('library lists cards with lazy covers, badges and metadata', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/');
  for (const title of Object.values(TITLES)) await expect(card(page, title)).toBeVisible();
  await expect(card(page, `已删除视频${seed.xss}`)).toBeVisible();

  const main = card(page, TITLES.main);
  await expect(main.getByRole('link', { name: '演示UP主' })).toBeVisible();
  await expect(main).toContainText('12:44');
  await expect(main).toContainText('2P');
  await expect(main).not.toContainText('2 个分 P');
  await expect(main).toContainText('收藏于');
  await expect(main.locator('[data-remote="normal"]')).toHaveCount(0);
  await expect(main.locator('[data-archive="complete"]')).toHaveText('已归档');

  const cover = main.locator('img');
  await expect(cover).toHaveAttribute('src', `/media/covers/${seed.videos.main}?w=320`);
  await expect(cover).toHaveAttribute('loading', 'lazy');
  await expect.poll(() => cover.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(320);

  await expect(card(page, TITLES.invisible).locator('[data-remote]')).toHaveText('仅自己可见');
  await expect(card(page, TITLES.pending).locator('[data-archive]')).toHaveText('待下载');
});

test('search uses FTS from 3 characters and LIKE below, synced to the URL', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/');
  const searchForm = page.getByRole('search', { name: '全局搜索', exact: true });
  const search = searchForm.getByRole('searchbox');

  await search.fill('演示视频');
  await search.press('Enter');
  await expect(page).toHaveURL(`/?q=${encodeURIComponent('演示视频')}`);
  await expect(page.getByText('共 1 个视频')).toBeVisible();
  await expect(card(page, TITLES.main)).toBeVisible();

  await search.fill('坏U');
  await searchForm.getByRole('button', { name: '全局搜索', exact: true }).click();
  await expect(page.getByText('共 1 个视频')).toBeVisible();
  await expect(card(page, `已删除视频${seed.xss}`)).toBeVisible();
  await expect(card(page, `已删除视频${seed.xss}`).getByRole('link', { name: `坏UP${seed.xss}` })).toBeVisible();

  await page.reload();
  await expect(search).toHaveValue('坏U');
  await expect(cards(page)).toHaveCount(1);

  await search.fill('onerror');
  await search.press('Enter');
  await expect(card(page, `已删除视频${seed.xss}`)).toBeVisible();

  await search.fill('不存在的关键词');
  await search.press('Enter');
  await expect(page.getByText('没有符合条件的视频')).toBeVisible();

  await page.goBack();
  await expect(search).toHaveValue('onerror');
});

test('filters for invalid videos, archive status, folder and UP', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/');
  await expect(card(page, TITLES.main)).toBeVisible();

  await page.getByRole('button', { name: '筛选', exact: true }).click();
  await page.getByRole('combobox', { name: 'B 站状态' }).selectOption({ label: '失效（全部）' });
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get('remote_status') ===
      'reviewing,invisible,deleted,region_locked,charge_only,paid,converted_pgc',
  );
  await expect(cards(page)).toHaveCount(2);
  await expect(card(page, TITLES.invisible)).toBeVisible();
  await expect(card(page, `已删除视频${seed.xss}`)).toBeVisible();

  await page.getByRole('combobox', { name: '归档状态' }).selectOption({ label: '部分归档' });
  await expect(cards(page)).toHaveCount(1);
  await expect(card(page, TITLES.invisible)).toBeVisible();

  await page.reload();
  await page.getByRole('button', { name: '筛选', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'B 站状态' })).toHaveValue(/deleted/);
  await expect(page.getByRole('combobox', { name: '归档状态' })).toHaveValue('partial');
  await expect(cards(page)).toHaveCount(1);

  await page.getByRole('button', { name: '清除筛选' }).click();
  await expect(page).toHaveURL('/');

  await page.getByRole('combobox', { name: '收藏夹' }).selectOption({ label: '学习资料' });
  await expect(page).toHaveURL('/?folder=1002');
  await expect(card(page, TITLES.main)).toBeVisible();
  await expect(card(page, TITLES.pending)).toBeVisible();
  await expect(cards(page)).toHaveCount(2);

  await page.getByRole('combobox', { name: '清晰度' }).selectOption({ label: '720P' });
  await page.getByRole('combobox', { name: '编码' }).selectOption({ label: 'HEVC' });
  await expect(page).toHaveURL('/?folder=1002&qn=64&codec=hevc');
  await expect(cards(page)).toHaveCount(1);
  await page.getByRole('button', { name: '清除筛选' }).click();

  await page.getByRole('combobox', { name: '时长' }).selectOption({ label: '5–20 分钟' });
  await expect(page).toHaveURL('/?dur_min=300&dur_max=1200');
  await expect(cards(page)).toHaveCount(1);
  await expect(card(page, TITLES.main)).toBeVisible();
  await page.getByRole('button', { name: '清除筛选' }).click();

  await page.getByLabel('收藏起').fill('2000-01-01');
  await page.getByLabel('收藏止').fill('2000-01-02');
  await expect(page.getByText('没有符合条件的视频')).toBeVisible();
  await page.getByRole('button', { name: '清除筛选' }).click();

  await card(page, TITLES.pending).getByRole('link', { name: '演示UP主' }).click();
  await expect(page).toHaveURL('/?up=9001');
  await expect(page.getByText('UP 主：演示UP主')).toBeVisible();
  await expect(card(page, `已删除视频${seed.xss}`)).toHaveCount(0);
  await page.getByRole('button', { name: '取消 UP 主筛选' }).click();
  await expect(page).toHaveURL('/');
});

test('sorting is reflected in the URL and order of cards', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/?sort=duration&order=desc');
  await expect(cards(page).first()).toContainText(TITLES.main);
  await page.getByRole('button', { name: /切换为升序/ }).click();
  await expect(page).toHaveURL('/?sort=duration&order=asc');
  await expect(cards(page).last()).toContainText(TITLES.main);
  await expect(page.getByRole('combobox', { name: '排序' })).toHaveValue('duration');
});

test('library preserves filters and view, validates dates and clears empty results', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/?folder=1002&sort=view');
  await page.getByRole('button', { name: '列表视图' }).click();
  await card(page, TITLES.main).getByRole('link', { name: '演示UP主' }).click();
  await expect(page).toHaveURL('/?folder=1002&up=9001&sort=view');
  await page.reload();
  await expect(page.getByRole('button', { name: '列表视图' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: '筛选', exact: true }).click();
  await page.getByLabel('收藏起').fill('2026-01-02');
  await page.getByLabel('收藏止').fill('2026-01-01');
  await expect(page.getByRole('alert')).toContainText('起始日期不能晚于结束日期');
  await page.getByRole('button', { name: '清除筛选' }).click();
  await page.getByRole('combobox', { name: '编码' }).selectOption('av1');
  await page.getByRole('button', { name: '筛选', exact: true }).click();
  await expect(page.getByText('编码：AV1')).toBeVisible();
  await page.getByText('清空条件，查看全部视频').click();
  await expect(cards(page)).toHaveCount(5);
  await card(page, TITLES.main).getByRole('button', { name: '更多操作' }).click();
  await expect(page.getByRole('dialog')).toContainText(seed.videos.main);
  await page.getByRole('button', { name: '重新下载' }).click();
  await expect(page.getByRole('button', { name: '确认重新下载' })).toBeVisible();
  await page.keyboard.press('Escape');
});

test('library layout and mobile filters', async ({ page, seed }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openLoggedIn(page, seed.password, '/');
  await expect(cards(page)).toHaveCount(5);
  await page.evaluate(async () => Promise.all(Array.from(document.images, (i) => i.decode().catch(() => null))));
  for (const width of [1440, 963, 768, 320, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (width === 1440 || width === 390)
      await page.screenshot({ path: 'test-results/library-' + width + '.jpg', quality: 94, animations: 'disabled' });
    await page.getByRole('button', { name: '列表视图' }).click();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (width === 1440 || width === 390)
      await page.screenshot({ path: 'test-results/list-' + width + '.jpg', quality: 94, animations: 'disabled' });
    await page.getByRole('button', { name: '卡片视图' }).click();
  }
  await page.getByRole('button', { name: '筛选', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('归档状态').selectOption('complete');
  await expect(dialog.getByText('查看 3 个视频')).toBeVisible();
  await page.screenshot({ path: 'test-results/library-filters.jpg', quality: 94, animations: 'disabled' });
  await dialog.getByText('查看 3 个视频').click();
  await expect(cards(page)).toHaveCount(3);
});

test('library returns to the same scroll position after a video', async ({ page, seed }) => {
  await page.setViewportSize({ width: 390, height: 650 });
  await openLoggedIn(page, seed.password, '/');
  await page.getByRole('button', { name: '列表视图' }).click();
  const target = card(page, TITLES.pending).getByRole('link', { name: TITLES.pending });
  await target.scrollIntoViewIfNeeded();
  const top = await page.evaluate(() => window.scrollY);
  expect(top).toBeGreaterThan(0);
  await target.click();
  await expect(page).toHaveURL('/watch/' + seed.videos.pending);
  await page.goBack();
  await expect(target).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(top, 0);
});
