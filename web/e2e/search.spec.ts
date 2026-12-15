import type { Page } from '@playwright/test';
import { expect, openLoggedIn, test } from './fixtures';

const results = (page: Page) => page.getByRole('list', { name: '搜索结果' }).getByRole('listitem');

async function search(page: Page, q: string): Promise<void> {
  const form = page.getByRole('search', { name: '全局搜索', exact: true });
  await form.getByLabel('全局搜索关键词', { exact: true }).fill(q);
  await form.getByRole('button', { name: '全局搜索', exact: true }).click();
}

test('sidebar opens search; short and long keywords find danmaku and comments', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/');
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '内容搜索' }).click();
  await expect(page).toHaveURL('/search');
  await expect(page.getByText('输入关键词搜索已归档的弹幕或评论')).toBeVisible();

  await search(page, '彩虹');
  await expect(page).toHaveURL('/search?type=danmaku&q=%E5%BD%A9%E8%99%B9');
  await expect(page.getByText('共 2 条弹幕')).toBeVisible();
  await expect(results(page).locator('.hit-content')).toHaveText(['彩虹桥打卡 到此一游', '🌈彩虹桥再见']);
  await expect(results(page).nth(1).locator('mark')).toHaveText('彩虹');
  await expect(results(page).nth(0)).toContainText('P2 · 0:42');

  await page.getByRole('button', { name: '评论', exact: true }).click();
  await expect(page.getByRole('button', { name: '评论', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('共 2 条评论')).toBeVisible();
  await expect(results(page).locator('.hit-content')).toHaveText(['彩虹桥下的第一条评论', `彩虹评论${seed.xss}`]);
  await expect(results(page).nth(1).locator('.uname')).toHaveText(`路人${seed.xss}`);

  await search(page, '彩虹桥');
  await expect(results(page)).toHaveCount(1);
  await expect(results(page).locator('mark')).toHaveText('彩虹桥');
  await expect(results(page)).toContainText(`已删除视频${seed.xss}`);

  await search(page, '不存在的词');
  await expect(page.getByText('没有匹配的内容')).toBeVisible();
  await expect(page.locator('main img')).toHaveCount(0);
});

test('injected danmaku is listed as text', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/search?type=danmaku&q=onerror');
  const hit = results(page).filter({ hasText: '注入弹幕' });
  await expect(hit.locator('.hit-content')).toHaveText(`注入弹幕${seed.xss}`);
  await expect(hit.locator('mark')).toHaveText('onerror');
  await expect(page.locator('main img')).toHaveCount(0);
});

test('a danmaku hit seeks the player once and drops t from the URL', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/search?type=danmaku&q=%E5%BD%A9%E8%99%B9%E6%A1%A5');
  await results(page).first().getByRole('link').click();
  await expect(page).toHaveURL(`/watch/${seed.videos.main}?cid=${seed.cids.main_p2}`);
  await expect(page.locator('.page-list li.active')).toContainText('P2 长视频');
  await expect
    .poll(() => page.locator('.player video').evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeCloseTo(seed.search_dm_seconds, 0);
});

test('a comment hit opens the comment section of the video', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/search?type=comment&q=%E5%BD%A9%E8%99%B9%E6%A1%A5');
  await results(page).first().getByRole('link').click();
  await expect(page).toHaveURL(`/watch/${seed.videos.deleted}#comment-900`);
  await expect(page.locator('#comment-900[aria-current="location"]')).toBeInViewport();
  await expect(page.getByRole('region', { name: '评论' })).toContainText('彩虹桥下的第一条评论');
});

test('search type submits the latest draft and clearing resets results', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/');
  await page.goto('/search');
  const keyword = page.getByLabel('全局搜索关键词');
  await expect(page.getByRole('searchbox')).toHaveCount(1);
  await search(page, '彩虹');
  await expect(results(page)).toHaveCount(2);
  await keyword.fill('彩虹桥');
  await page.getByRole('button', { name: '评论', exact: true }).click();
  await expect(results(page)).toHaveCount(1);
  await expect(page.getByText('共 1 条评论')).toBeVisible();
  await expect(page.getByLabel('搜索范围')).toHaveValue('comment');
  await page.screenshot({ path: test.info().outputPath('comments.png') });
  await page.goBack();
  await expect(keyword).toHaveValue('彩虹');
  await expect(results(page)).toHaveCount(2);
  await page.screenshot({ path: test.info().outputPath('search.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ animations: 'disabled', path: test.info().outputPath('mobile.png') });
  await keyword.clear();
  await expect(results(page)).toHaveCount(0);
  await expect(page.getByText('输入关键词搜索已归档的弹幕或评论')).toBeVisible();
});
