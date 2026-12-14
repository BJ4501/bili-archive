import type { Locator, Page } from '@playwright/test';
import { disableHevc, expect, openLoggedIn, test } from './fixtures';

const videoProp = <T>(page: Page, fn: (v: HTMLVideoElement) => T) => page.locator('.player video').evaluate(fn);

const danmaku = (page: Page, text?: string): Locator =>
  page.locator('.danmaku-area .dm', text === undefined ? {} : { hasText: text });

async function play(page: Page): Promise<void> {
  await page.getByRole('button', { name: '播放', exact: true }).click();
  await expect(page.getByRole('button', { name: '暂停' })).toBeVisible();
}

test('plays the seeded video with danmaku, subtitles and persisted settings', async ({ page, seed }) => {
  await disableHevc(page);
  await openLoggedIn(page, seed.password, `/watch/${seed.videos.main}`);
  await expect(page.locator('.player-info')).toContainText('当前编码：480P AVC · avc1.64000D · 320×240');
  await page.getByRole('button', { name: '播放器设置' }).click();
  const unsupported = page.getByRole('link', { name: '下载 MP4' });
  await expect(unsupported).toHaveAttribute('href', `/media/export/${seed.cids.main_p1}.mp4?qn=64`);
  await expect(page.locator('.player-info')).toContainText('720P HEVC 浏览器不支持');

  await page.keyboard.press('Escape');
  await play(page);
  await expect.poll(() => videoProp(page, (v) => v.currentTime)).toBeGreaterThan(1);
  await expect(danmaku(page, '滚动弹幕')).toHaveClass(/dm-scroll/);
  await expect(danmaku(page, '顶部红色弹幕')).toHaveClass(/dm-top/);
  await expect(danmaku(page, '顶部红色弹幕')).toHaveCSS('color', 'rgb(255, 0, 0)');
  await expect(danmaku(page, '底部绿色小字')).toHaveClass(/dm-bottom/);
  await expect(danmaku(page, `注入弹幕${seed.xss}`)).toBeVisible();

  const tracks = page.locator('.player video track');
  await expect(tracks).toHaveCount(1);
  await expect(tracks).toHaveAttribute('srclang', 'zh-CN');
  await page.getByRole('button', { name: '播放器设置' }).click();
  await expect(page.getByRole('combobox', { name: '字幕' })).toHaveValue('zh-CN');
  await expect
    .poll(() => videoProp(page, (v) => [v.textTracks[0]?.mode, v.textTracks[0]?.cues?.length ?? 0]))
    .toEqual(['showing', 2]);

  const toggle = page.getByRole('button', { name: '弹幕', exact: true });
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('d');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(danmaku(page)).toHaveCount(0);

  await page.reload();
  await expect(page.getByRole('button', { name: '弹幕', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: '弹幕', exact: true }).click();
  await page.getByRole('button', { name: '弹幕设置' }).click();
  const settings = page.getByRole('form', { name: '弹幕设置' });
  await settings.getByLabel('屏蔽词').fill('广告\n/^顶部/');
  await settings.getByLabel('屏蔽词').blur();
  await settings.getByLabel('显示区域').selectOption({ label: '全屏' });
  await play(page);
  await expect.poll(() => videoProp(page, (v) => v.currentTime)).toBeGreaterThan(3);
  await expect(danmaku(page, '第二句之后')).toBeVisible();
  await expect(danmaku(page, '屏蔽词测试')).toHaveCount(0);
  await expect(danmaku(page, '顶部红色弹幕')).toHaveCount(0);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('bili-archive.danmaku') ?? '{}'));
  expect(stored).toMatchObject({ enabled: true, area: 1, blocked: ['广告', '/^顶部/'] });
});

test('switches quality, page versions and pages', async ({ page, seed }) => {
  await disableHevc(page);
  await openLoggedIn(page, seed.password, `/watch/${seed.videos.main}`);
  const quality = page.getByRole('combobox', { name: '清晰度' });
  await expect(quality.locator('option')).toHaveText(['720P HEVC（不支持）', '480P AVC', '360P AVC']);
  await expect(quality.locator('option', { hasText: '720P HEVC' })).toBeDisabled();
  await expect.poll(() => videoProp(page, (v) => v.videoWidth)).toBe(320);

  await quality.selectOption({ label: '360P AVC' });
  await expect(page.locator('.player-info')).toContainText('当前编码：360P AVC · avc1.64000D · 352×288');
  await expect.poll(() => videoProp(page, (v) => v.videoWidth)).toBe(352);

  await page.getByRole('button', { name: '播放器设置' }).click();
  const version = page.getByRole('combobox', { name: '版本' });
  await expect(version.locator('option')).toHaveText([
    `当前版本 cid ${seed.cids.main_p1}`,
    `旧版本 cid ${seed.cids.main_p1_old}（已下线）`,
  ]);
  await version.selectOption({ index: 1 });
  await expect(page).toHaveURL(`/watch/${seed.videos.main}?p=1&cid=${seed.cids.main_p1_old}`);
  await expect(page.locator('.player-info')).toContainText('当前编码：480P AVC · avc1.64000D · 352×288');
  await expect(page.getByRole('link', { name: `CID ${seed.cids.main_p1_old}` })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.locator('.page-list .badge', { hasText: '已下线' })).toBeVisible();

  await page.getByRole('link', { name: 'P2 长视频' }).click();
  await expect(page).toHaveURL(`/watch/${seed.videos.main}?p=2`);
  await expect(page.locator('.player-info')).toContainText('当前编码：360P AVC · avc1.64000A · 160×120');
  await expect(page.getByRole('combobox', { name: '版本' })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: '字幕' })).toHaveCount(0);
});

test('loads danmaku by time window, prefetches and resets on seek', async ({ page, seed }) => {
  const windows: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === `/api/pages/${seed.cids.main_p2}/danmaku`) {
      windows.push(`${url.searchParams.get('from')}-${url.searchParams.get('to')}`);
    }
  });
  await openLoggedIn(page, seed.password, `/watch/${seed.videos.main}?p=2`);
  await play(page);
  await expect(danmaku(page, '窗口0 第5秒')).toBeVisible({ timeout: 10_000 });
  expect(windows).toEqual(['0-360', '360-720']);

  await page.keyboard.press('ArrowRight');
  await expect.poll(() => videoProp(page, (v) => v.currentTime)).toBeGreaterThan(9);
  await expect(danmaku(page, '窗口0 第5秒')).toHaveCount(0);

  const seek = (seconds: number) =>
    page.locator('.player video').evaluate((v: HTMLVideoElement, t) => {
      v.currentTime = t;
    }, seconds);
  await seek(714);
  await expect(danmaku(page, '窗口1 第715秒')).toBeVisible();
  await expect(danmaku(page, '窗口0')).toHaveCount(0);
  await seek(723.5);
  await expect(danmaku(page, '窗口2 第725秒')).toBeVisible();
  await expect(danmaku(page, '窗口1 第715秒')).toHaveCount(0);
  expect(windows).toContain('720-1080');
});

test('hotkeys control playback, volume and fullscreen', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, `/watch/${seed.videos.main}?p=2`);
  await expect.poll(() => videoProp(page, (v) => v.readyState)).toBeGreaterThan(0);
  await page.locator('body').press(' ');
  await expect.poll(() => videoProp(page, (v) => v.paused)).toBe(false);
  await page.locator('body').press(' ');
  await expect.poll(() => videoProp(page, (v) => v.paused)).toBe(true);
  const before = await videoProp(page, (v) => v.currentTime);
  await page.locator('body').press('ArrowRight');
  await expect.poll(() => videoProp(page, (v) => v.currentTime)).toBeCloseTo(before + 5, 0);
  await page.locator('body').press('ArrowLeft');
  await expect.poll(() => videoProp(page, (v) => v.currentTime)).toBeCloseTo(before, 0);
  await page.locator('body').press('ArrowDown');
  await expect.poll(() => videoProp(page, (v) => v.volume)).toBeCloseTo(0.9);
  await page.locator('body').press('ArrowUp');
  await expect.poll(() => videoProp(page, (v) => v.volume)).toBe(1);

  await page.getByRole('combobox', { name: '倍速' }).selectOption({ label: '1.5×' });
  await expect.poll(() => videoProp(page, (v) => v.playbackRate)).toBe(1.5);
  await page.locator('body').press('f');
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.className)).toContain('player');
  await expect(page.getByRole('button', { name: '退出全屏' })).toBeVisible();
  await page.locator('body').press('f');
  await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBeNull();
});

test('comments render flags, placeholders and pagination without loading remote media', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, `/watch/${seed.videos.main}`);
  const section = page.getByRole('region', { name: '评论' });
  const items = section.locator('.comment');
  await expect(items).toHaveCount(20);
  await expect(section).toContainText('已归档 29 / 共 39（全量未翻完（达页上限））');
  await expect(section).not.toContainText('不完整');
  await expect(items.nth(0)).toContainText('置顶评论：欢迎观看');
  await expect(items.nth(0).locator('.badge')).toHaveText('置顶');
  await expect(items.nth(0).locator('.avatar')).toHaveText('演');
  await expect(items.nth(1).locator('.badge')).toHaveText('UP 赞过');
  await expect(items.nth(1).locator('.emote')).toHaveText('[doge]');
  await expect(items.nth(2)).toContainText('[图片]');
  await expect(items.nth(3).locator('.comment-content')).toHaveText(`注入评论${seed.xss}`);
  await expect(items.nth(3).locator('.uname')).toHaveText(`路人${seed.xss}`);
  await expect(items.nth(4)).toContainText('普通评论 24');
  await expect(page.locator('main img')).toHaveCount(0);

  await section.getByRole('button', { name: '加载更多' }).click();
  await expect(items).toHaveCount(29);
  await expect(section.getByRole('button', { name: '加载更多' })).toHaveCount(0);

  await section.getByRole('button', { name: '最新' }).click();
  await expect(section.getByRole('button', { name: '最新' })).toHaveAttribute('aria-pressed', 'true');
  await expect(items).toHaveCount(20);
  await expect(items.nth(4)).toContainText('普通评论 00');
});

test('offers the MP4 export when no codec is playable', async ({ page, seed }) => {
  await page.addInitScript(() => {
    MediaSource.isTypeSupported = () => false;
  });
  await openLoggedIn(page, seed.password, `/watch/${seed.videos.main}`);
  const alert = page.getByRole('alert').filter({ hasText: '浏览器不支持' });
  await expect(alert).toContainText('hvc1.1.6.L60.90');
  await expect(alert.getByRole('link', { name: '下载 MP4' })).toHaveAttribute(
    'href',
    `/media/export/${seed.cids.main_p1}.mp4`,
  );
  await expect(page.locator('.player video')).toHaveCount(0);
  await expect(page.getByRole('region', { name: '评论' }).locator('.comment')).toHaveCount(20);
});
