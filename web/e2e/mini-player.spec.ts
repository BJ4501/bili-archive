import type { Page } from '@playwright/test';
import type { VideoDetail } from '../src/api/types';
import { disableHevc, expect, expectLoginRedirect, loginAs, openLoggedIn, test } from './fixtures';

async function openLibrary(page: Page): Promise<void> {
  await page.getByRole('button', { name: '展开侧栏', exact: true }).click();
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '视频库', exact: true }).click();
  await expect(page).toHaveURL('/');
}

test('navigation and return keep the same video playing without reloading its source', async ({ page, seed }) => {
  const target = `/watch/${seed.videos.main}?p=2&t=30`;
  await page.goto(target);
  await expectLoginRedirect(page, target);
  await loginAs(page, seed.password);
  await expect(page).toHaveURL(`/watch/${seed.videos.main}?p=2`);
  const video = page.locator('.player video');
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(30, 0);
  await page.getByRole('combobox', { name: '倍速', exact: true }).selectOption('1.5');
  await page.getByRole('button', { name: '播放', exact: true }).click();
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(30);
  const element = (await page.$('video'))!;
  const source = await element.evaluate((v) => v.currentSrc);
  await element.evaluate((v) => {
    v.dataset.playbackEvents = '';
    for (const event of ['pause', 'emptied', 'loadedmetadata']) {
      v.addEventListener(event, () => {
        v.dataset.playbackEvents += `${event},`;
      });
    }
  });

  await openLibrary(page);
  const mini = page.getByRole('region', { name: '小窗播放器', exact: true });
  await expect(mini).toBeVisible();
  expect(await element.evaluate((v) => v.isConnected && !v.paused)).toBe(true);
  const before = await element.evaluate((v) => v.currentTime);
  await expect.poll(() => element.evaluate((v) => v.currentTime)).toBeGreaterThan(before + 0.2);
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('radio', { name: '深色' }).check();
  await expect(mini).toBeVisible();
  await mini.getByRole('button', { name: '返回播放页', exact: true }).click();
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === `/watch/${seed.videos.main}` &&
      url.searchParams.get('p') === '2' &&
      url.searchParams.get('cid') === seed.cids.main_p2 &&
      !url.searchParams.has('t'),
  );
  await expect(page.getByRole('heading', { name: /视频选集/ })).toBeVisible();
  await expect(mini).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: '倍速', exact: true })).toHaveValue('1.5');
  expect(await element.evaluate((v) => v.isConnected && !v.paused)).toBe(true);
  expect(await element.evaluate((v) => v.currentSrc)).toBe(source);
  await expect(video).toHaveAttribute('data-playback-events', '');

  await page.goBack();
  await expect(page).toHaveURL('/admin/settings');
  await expect(mini).toBeVisible();
  await page.goForward();
  await expect(page.getByRole('heading', { name: /视频选集/ })).toBeVisible();
  expect(await element.evaluate((v) => v.isConnected && !v.paused)).toBe(true);
  await expect(video).toHaveAttribute('data-playback-events', '');
  await expect(video).toHaveCount(1);
});

test('a paused player retains quality, subtitles, speed and volume after returning', async ({ page, seed }) => {
  await disableHevc(page);
  await openLoggedIn(page, seed.password, `/watch/${seed.videos.main}`);
  const video = page.locator('.player video');
  await expect(page.locator('.player-info')).toContainText('当前编码：480P AVC');
  await page.getByRole('combobox', { name: '清晰度', exact: true }).selectOption({ label: '360P AVC' });
  await expect(page.locator('.player-info')).toContainText('当前编码：360P AVC');
  const quality = await page.getByRole('combobox', { name: '清晰度', exact: true }).inputValue();
  await page.getByRole('button', { name: '播放器设置' }).click();
  await page.getByRole('combobox', { name: '字幕', exact: true }).selectOption('');
  await page.getByRole('combobox', { name: '倍速', exact: true }).selectOption('1.5');
  await page.locator('body').press('ArrowDown');
  await video.evaluate((v: HTMLVideoElement) => {
    v.currentTime = 2;
  });
  const source = await video.evaluate((v: HTMLVideoElement) => v.currentSrc);
  await video.evaluate((v) => {
    v.dataset.retained = 'yes';
  });
  await openLibrary(page);
  const mini = page.getByRole('region', { name: '小窗播放器', exact: true });
  await expect(mini).toBeHidden();
  await page.goBack();
  await expect(page.getByRole('heading', { name: /视频选集/ })).toBeVisible();
  await expect(page.getByRole('combobox', { name: '清晰度', exact: true })).toHaveValue(quality);
  await page.getByRole('button', { name: '播放器设置' }).click();
  await expect(page.getByRole('combobox', { name: '字幕', exact: true })).toHaveValue('');
  await expect(page.getByRole('combobox', { name: '倍速', exact: true })).toHaveValue('1.5');
  await expect(video).toHaveAttribute('data-retained', 'yes');
  expect(
    await video.evaluate((v: HTMLVideoElement) => ({
      paused: v.paused,
      volume: v.volume,
      currentTime: v.currentTime,
      source: v.currentSrc,
      subtitle: v.textTracks[0]?.mode,
    })),
  ).toEqual({ paused: true, volume: 0.9, currentTime: 2, source, subtitle: 'disabled' });
});

test('newly archived qualities do not reset the current media source on return', async ({ page, seed }) => {
  await disableHevc(page);
  let reads = 0;
  await page.route(`**/api/videos/${seed.videos.main}`, async (route) => {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const video = (await response.json()) as VideoDetail;
    if (++reads === 1) {
      video.pages = video.pages.map((part) =>
        part.cid === seed.cids.main_p1
          ? {
              ...part,
              media_tracks: part.media_tracks.filter((track) => track.kind !== 'video' || track.qn === 16),
            }
          : part,
      );
    }
    await route.fulfill({ response, json: video });
  });
  await openLoggedIn(page, seed.password, `/watch/${seed.videos.main}`);
  await expect(page.locator('.player-info')).toContainText('当前编码：360P AVC');
  const quality = page.getByRole('combobox', { name: '清晰度', exact: true });
  const selected = await quality.inputValue();
  const video = page.locator('.player video');
  await video.evaluate((v: HTMLVideoElement) => {
    v.currentTime = 2;
  });
  const source = await video.evaluate((v: HTMLVideoElement) => v.currentSrc);
  await page.getByRole('button', { name: '播放器设置' }).click();
  await page.getByRole('button', { name: '小窗播放' }).click();
  await page.getByRole('button', { name: '返回播放页', exact: true }).click();
  await expect(quality.locator('option')).toHaveText(['720P HEVC（不支持）', '480P AVC', '360P AVC']);
  await expect(quality).toHaveValue(selected);
  expect(await video.evaluate((v: HTMLVideoElement) => v.currentSrc)).toBe(source);
  expect(await video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBe(2);
});

test('mini controls pause, resume and close without hijacking other pages hotkeys', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, `/watch/${seed.videos.main}?p=2`);
  await page.getByRole('button', { name: '播放', exact: true }).click();
  const video = page.locator('.player video');
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0);
  const element = (await page.$('video'))!;
  await openLibrary(page);
  const mini = page.getByRole('region', { name: '小窗播放器', exact: true });
  await expect(mini).toBeVisible();
  await page.locator('main').focus();
  await page.keyboard.press(' ');
  expect(await element.evaluate((v) => v.paused)).toBe(false);
  await mini.getByRole('button', { name: '暂停', exact: true }).click();
  await expect.poll(() => element.evaluate((v) => v.paused)).toBe(true);
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '任务队列', exact: true }).click();
  await expect(mini.getByRole('button', { name: '播放', exact: true })).toBeVisible();
  await mini.getByRole('button', { name: '播放', exact: true }).click();
  await expect.poll(() => element.evaluate((v) => v.paused)).toBe(false);
  await mini.getByRole('button', { name: '关闭小窗', exact: true }).click();
  await expect(mini).toHaveCount(0);
  await expect(video).toHaveCount(0);
  expect(await element.evaluate((v) => v.paused && !v.isConnected)).toBe(true);
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '设置', exact: true }).click();
  await expect(page.locator('video')).toHaveCount(0);
});

test('a search timestamp seeks an already loaded mini player without replacing it', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, `/watch/${seed.videos.main}?p=2`);
  const video = page.locator('.player video');
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(0);
  await video.evaluate((v) => {
    v.dataset.retained = 'yes';
  });
  await openLibrary(page);
  await page.getByRole('navigation', { name: '主导航' }).getByRole('link', { name: '内容搜索', exact: true }).click();
  await expect(page.getByRole('heading', { name: '内容搜索' })).toBeVisible();
  const form = page.getByRole('search', { name: '全局搜索', exact: true });
  await form.getByLabel('全局搜索关键词', { exact: true }).fill('彩虹桥');
  await form.getByRole('button', { name: '全局搜索', exact: true }).click();
  await page.getByRole('list', { name: '搜索结果' }).getByRole('listitem').first().getByRole('link').click();
  await expect(page).toHaveURL(`/watch/${seed.videos.main}?cid=${seed.cids.main_p2}`);
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeCloseTo(seed.search_dm_seconds, 0);
  await expect(video).toHaveAttribute('data-retained', 'yes');
});

test('opening another video replaces the player and logout clears playback', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, `/watch/${seed.videos.main}?p=2`);
  await page.getByRole('button', { name: '播放', exact: true }).click();
  const video = page.locator('.player video');
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0);
  const original = (await page.$('video'))!;
  await openLibrary(page);
  await page.getByRole('link', { name: `已删除视频${seed.xss}`, exact: true }).click();
  await expect(page).toHaveURL(`/watch/${seed.videos.deleted}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`已删除视频${seed.xss}`);
  await expect.poll(() => original.evaluate((v) => v.paused && !v.isConnected)).toBe(true);
  await expect(video).toHaveCount(1);
  await page.getByRole('button', { name: '播放', exact: true }).click();
  const replacement = (await page.$('video'))!;
  await openLibrary(page);
  await expect(page.getByRole('region', { name: '小窗播放器', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '退出', exact: true }).click();
  await expect(page.getByRole('heading', { name: '管理员登录', exact: true })).toBeVisible();
  await expect(video).toHaveCount(0);
  expect(await replacement.evaluate((v) => v.paused && !v.isConnected)).toBe(true);
  await page.getByLabel('管理员密码').fill(seed.password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await expect(page.getByRole('heading', { name: '视频库', exact: true })).toBeVisible();
  await expect(video).toHaveCount(0);
});

test('mobile mini player fits the viewport and returns to the same playing video', async ({ page, seed }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openLoggedIn(page, seed.password, `/watch/${seed.videos.main}?p=2`);
  await page.getByRole('button', { name: '播放', exact: true }).click();
  const video = page.locator('.player video');
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0);
  await video.evaluate((v) => {
    v.dataset.retained = 'yes';
  });
  await openLibrary(page);
  const mini = page.getByRole('region', { name: '小窗播放器', exact: true });
  await expect(mini).toBeVisible();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const rect = (await mini.boundingBox())!;
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.y).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.width).toBeLessThanOrEqual(width);
    expect(rect.y + rect.height).toBeLessThanOrEqual(844);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await mini.getByRole('button', { name: '返回播放页', exact: true }).click();
  await expect(page.getByRole('heading', { name: /视频选集/ })).toBeVisible();
  await expect(mini).toHaveCount(0);
  await expect(video).toHaveAttribute('data-retained', 'yes');
  expect(await video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(false);
});
