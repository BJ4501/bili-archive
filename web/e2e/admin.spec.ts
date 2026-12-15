import type { Page, Route } from '@playwright/test';
import { expect, openLoggedIn, test } from './fixtures';

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

const GB = 1024 ** 3;

async function routeApi(
  page: Page,
  method: string,
  match: (url: URL) => boolean,
  handler: (route: Route) => Promise<void>,
): Promise<void> {
  await page.route(
    (url) => match(url),
    (route) => (route.request().method() === method ? handler(route) : route.fallback()),
  );
}

test('stats page shows storage and queue, and mocked alarms', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/admin/stats');
  await expect(page.getByRole('heading', { name: '统计', exact: true })).toBeVisible();
  await expect(page.getByLabel('存储')).toContainText('媒体占用');
  await expect(page.getByRole('table', { name: '队列长度' }).getByRole('row', { name: /P1 下载/ })).toBeVisible();
  await expect(page.getByTestId('circuit-state')).toHaveText('正常');
  await expect(page.getByText('P1 视频下载已暂停')).toHaveCount(0);

  const real = await (await page.request.get('/api/stats')).json();
  await routeApi(
    page,
    'GET',
    (u) => u.pathname === '/api/stats',
    (route) =>
      json(route, {
        ...real,
        storage: {
          ...real.storage,
          disk: { total: 1000 * GB, free: 40 * GB, low: true, min_free_ratio: 0.05, min_free_bytes: 20 * GB },
        },
        endpoints: {
          '/x/v3/fav/resource/list': {
            total: 20,
            ok: 10,
            api_error: 0,
            http_error: 6,
            risk: 4,
            success_rate: 0.5,
            last_code: -412,
            last_at: 1,
          },
          '/x/web-interface/view': {
            total: 10,
            ok: 10,
            api_error: 0,
            http_error: 0,
            risk: 0,
            success_rate: 1,
            last_code: 0,
            last_at: 1,
          },
        },
        circuit: {
          state: 'open',
          reason: 'http 412',
          level: 1,
          trips: 2,
          open_until: 1,
          retry_in: 900,
          notice: '请手动验证',
        },
      }),
  );
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  const disk = page.getByRole('alert').filter({ hasText: '磁盘剩余空间不足' });
  await expect(disk).toContainText('低于 5% 或 20GB');
  await expect(disk).toContainText('P1 视频下载已暂停');
  await expect(page.getByRole('alert').filter({ hasText: 'API 熔断' })).toContainText('已熔断（http 412）');
  await expect(page.getByTestId('circuit-state')).toHaveText('已熔断');
  const endpoints = page.getByRole('table', { name: '接口成功率' });
  await expect(endpoints.getByRole('row', { name: /fav\/resource\/list/ })).toContainText('50.0%');
  await expect(endpoints.getByRole('row', { name: /web-interface\/view/ })).toContainText('100.0%');
});

test('account: mobile layout, cookie file and mode draft', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/admin/account');
  for (const width of [1440, 915, 766, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.getByRole('button', { name: '生成二维码' })).toBeInViewport();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.getByLabel(/小号模式/).check();
  await page.getByLabel('目标用户 UID').fill('0');
  await page.getByLabel('目标用户 UID').blur();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByLabel(/主号模式/)).toBeChecked();
  await page.getByRole('button', { name: '导入 Cookie' }).click();
  const file = [
    '#HttpOnly_.bilibili.com\tTRUE\t/\tTRUE\t0\tSESSDATA\tabc',
    '.bilibili.com\tTRUE\t/\tTRUE\t0\tbili_jct\tdef',
    '.example.org\tTRUE\t/\tTRUE\t0\tother\tunused',
  ];
  await page
    .getByLabel('选择 cookies.txt')
    .setInputFiles({ name: 'cookies.txt', mimeType: 'text/plain', buffer: Buffer.from(file.join('\n')) });
  await expect(page.getByLabel('Cookie', { exact: true })).toHaveValue(file.slice(0, 2).join('\n'));
  await expect(page.getByRole('button', { name: '导入', exact: true })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('account: mode switch, QR login and cookie import', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/admin/account');
  await expect(page.getByTestId('account-mode')).toHaveText('主号模式');
  await expect(page.getByTestId('account-status')).toHaveText('未登录');

  const modeForm = page.getByRole('form', { name: '账号模式' });
  await expect(modeForm.getByRole('button', { name: '保存模式' })).toHaveCount(0);
  await modeForm.getByLabel(/小号模式/).check();
  await expect(modeForm.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '生成二维码' })).toBeDisabled();
  await modeForm.getByRole('button', { name: '保存模式' }).click();
  await expect(modeForm.getByRole('alert')).toHaveText('请输入有效的正整数 UID');
  await modeForm.getByLabel('目标用户 UID').fill('12345');
  await modeForm.getByRole('button', { name: '保存模式' }).click();
  await expect(page.getByRole('status').filter({ hasText: '已切换到小号模式' })).toHaveText('已切换到小号模式');
  await expect(page.getByTestId('account-mode')).toHaveText('小号模式');
  await expect(page.getByLabel('登录状态')).toContainText('小号模式只能拉取公开收藏夹');
  await page.reload();
  await expect(modeForm.getByLabel('目标用户 UID')).toHaveValue('12345');
  await modeForm.getByLabel(/主号模式/).check();
  await modeForm.getByRole('button', { name: '保存模式' }).click();
  await expect(page.getByTestId('account-mode')).toHaveText('主号模式');

  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20"/></svg>';
  await routeApi(
    page,
    'POST',
    (u) => u.pathname === '/api/bili/qrcode',
    (route) =>
      json(route, {
        key: 'qr-key-1',
        url: 'https://passport.bilibili.com/h5-app/passport/login/scan?x=1',
        svg,
        expires_in: 180,
      }),
  );
  const states = ['expired', 'scanned', 'success'];
  await routeApi(
    page,
    'GET',
    (u) => u.pathname === '/api/bili/qrcode/qr-key-1/status',
    (route) => json(route, { state: states.length > 1 ? states.shift() : states[0], message: null }),
  );
  const qrPanel = page.getByRole('region', { name: '扫码登录' });
  await qrPanel.getByRole('button', { name: '生成二维码' }).click();
  const img = qrPanel.getByRole('img', { name: '登录二维码' });
  await expect(img).toHaveAttribute('src', `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
  await expect(page.getByTestId('qr-state')).toHaveText('二维码已过期');
  await qrPanel.getByRole('button', { name: '重新生成二维码' }).click();
  await expect(page.getByTestId('qr-state')).toHaveText('已扫码，请在手机上确认');
  await expect(page.getByTestId('qr-state')).toHaveText('登录成功');
  await expect(img).toHaveCount(0);

  const real = await (await page.request.get('/api/bili/status')).json();
  let posted: unknown = null;
  await routeApi(
    page,
    'POST',
    (u) => u.pathname === '/api/bili/cookie',
    (route) => {
      posted = route.request().postDataJSON();
      return json(route, {
        warnings: ['未提供 refresh_token，已禁用自动刷新'],
        status: { ...real, status: 'active', logged_in: true, uname: '测试用户', mid: 42 },
      });
    },
  );
  await page.getByRole('button', { name: '导入 Cookie' }).click();
  const cookieForm = page.getByRole('form', { name: '导入 Cookie' });
  const submit = cookieForm.getByRole('button', { name: '导入', exact: true });
  await expect(submit).toBeDisabled();
  const field = cookieForm.getByLabel('Cookie', { exact: true });
  await field.fill('SESSDATA=abc');
  await expect(submit).toBeDisabled();
  await expect(field).toHaveCSS('-webkit-text-security', 'disc');
  await cookieForm.getByText('显示凭证').click();
  await expect(field).toHaveCSS('-webkit-text-security', 'none');
  await cookieForm.getByText('清空').click();
  await expect(field).toHaveValue('');
  await field.fill('SESSDATA=abc; bili_jct=def');
  await submit.click();
  await expect(page.getByText('Cookie 已导入')).toBeVisible();
  await expect(page.getByLabel('登录状态')).toContainText('未提供 refresh_token，已禁用自动刷新');
  await expect(page.getByTestId('account-status')).toHaveText('已登录');
  await expect(page.getByLabel('登录状态')).toContainText('测试用户');
  await expect(page.getByLabel('登录状态')).toContainText('UID 42');
  await expect(cookieForm).toHaveCount(0);
  await page.getByRole('button', { name: '重新登录' }).click();
  await expect(field).toHaveValue('');
  expect(posted).toEqual({ cookie: 'SESSDATA=abc; bili_jct=def', refresh_token: null });
});

test('folders: narrow editor and shared dropdown', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/admin/folders');
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 640 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.getByLabel('同步 学习资料').click();
    const drawer = page.getByRole('dialog', { name: '收藏夹配置' });
    await expect(drawer.getByLabel('清晰度策略')).toBeVisible();
    await expect(drawer.locator('.ui-arrow-select svg')).toHaveCSS('right', '10px');
    await drawer.getByLabel(/全量评论/).scrollIntoViewIfNeeded();
    await expect(drawer.getByLabel(/全量评论/)).toBeInViewport({ ratio: 1 });
    await expect(drawer.getByText('保存修改')).toBeInViewport({ ratio: 1 });
    expect(await drawer.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
    await expect(page.getByLabel('同步 学习资料')).not.toBeChecked();
  }
});

test('folders: local list, monitoring, policies, sync, remote refresh and add', async ({ page, seed }) => {
  const remoteCalls: string[] = [];
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (url.pathname === '/api/folders' && r.method() === 'GET') remoteCalls.push(url.searchParams.get('remote') ?? '');
  });
  await openLoggedIn(page, seed.password, '/admin/folders');
  const folders = page.getByRole('list', { name: '收藏夹列表' });
  const study = folders.getByRole('listitem').filter({ hasText: '学习资料' });
  await expect(folders.getByRole('listitem').filter({ hasText: '默认收藏夹' })).toBeVisible();
  const toggle = study.getByLabel('同步 学习资料');
  const drawer = page.getByRole('dialog', { name: '收藏夹配置' });
  const save = drawer.getByText('保存修改');
  const configure = study.getByRole('button', { name: '配置' });
  const quality = drawer.getByLabel('清晰度策略');
  const comments = drawer.getByLabel(/全量评论/);
  const search = page.getByLabel('搜索收藏夹');
  const more = study.getByLabel('更多操作 学习资料');
  const receipt = page.getByRole('status');
  await expect(toggle).not.toBeChecked();
  await expect(study.getByText('立即同步')).toHaveCount(0);
  expect(new Set(remoteCalls)).toEqual(new Set(['false']));
  await search.fill('#1002');
  await expect(folders.getByRole('listitem')).toHaveCount(1);
  await search.fill('没有匹配');
  await page.getByText('清除筛选').click();
  await page.getByLabel('收藏夹排序').selectOption('收藏数最多');
  await expect(folders.getByRole('listitem').first()).toContainText('默认收藏夹');
  await configure.click();
  await expect(save).toBeDisabled();
  await quality.selectOption('max:720p');
  await comments.check();
  await drawer.getByText('取消').click();
  await page.getByRole('button', { name: '放弃修改' }).click();
  await toggle.click();
  await expect(quality).toHaveValue('');
  await expect(comments).not.toBeChecked();
  await expect(drawer.getByLabel(/指定起始时间/)).toBeChecked();
  await drawer.getByText('近 7 天').click();
  await expect(drawer.getByLabel('起始时间', { exact: true })).not.toHaveValue('');
  await drawer
    .getByLabel(/跟随全局设置/)
    .first()
    .check();
  await save.click();
  await expect(toggle).toBeChecked();
  await expect(folders.getByLabel('同步 默认收藏夹')).not.toBeChecked();
  await expect(receipt).toHaveText(/^已更新「学习资料」，已加入同步任务 #\d+$/);
  await expect(receipt.getByRole('link')).toHaveAttribute('href', /jobs\?q=%23\d+/);
  await page.screenshot({ path: test.info().outputPath('receipt.png'), animations: 'disabled' });
  await page.getByRole('button', { name: /已开启\s*1/ }).click();
  await expect(folders.getByRole('listitem')).toHaveCount(1);
  await configure.click();
  await quality.selectOption('max:720p');
  await comments.check();
  await save.click();
  await expect(receipt).toHaveText(/^已更新「学习资料」，新排入 \d+ 个全量评论任务（P4）$/);
  await study.getByText('立即同步').click();
  await expect(receipt).toHaveText(/^「学习资料」已加入同步任务 #\d+$/);
  await more.click();
  await study.getByText('全量同步').click();
  const fullSync = page.getByRole('dialog', { name: '全量同步' });
  await fullSync.getByRole('button', { name: '取消', exact: true }).click();
  await expect(fullSync).toBeHidden();
  await more.click();
  await study.getByText('全量同步').click();
  await fullSync.getByRole('button', { name: '开始同步' }).click();
  await expect(fullSync).toBeHidden();
  await expect(receipt).toHaveText(/^「学习资料」已加入全量同步任务 #\d+$/);
  await page.reload();
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(quality).toHaveValue('max:720p');
  await expect(comments).toBeChecked();
  await quality.selectOption('');
  await comments.uncheck();
  await save.click();
  await expect(toggle).not.toBeChecked();
  await expect(study.getByText('立即同步')).toHaveCount(0);
  await expect(receipt).toHaveText('已更新「学习资料」');

  const local = await (await page.request.get('/api/folders?remote=false')).json();
  await routeApi(
    page,
    'GET',
    (u) => u.pathname === '/api/folders' && u.searchParams.get('remote') === 'true',
    (route) =>
      json(route, {
        ...local,
        notices: ['无法获取收藏夹列表：模拟失败'],
        folders: local.folders.map((f: { media_id: number }, i: number) => ({ ...f, listed: i !== 0 })),
      }),
  );
  await page.getByRole('button', { name: '从 B 站刷新列表' }).click();
  await expect(page.getByRole('list', { name: '提示' })).toHaveText('无法获取收藏夹列表：模拟失败');
  await expect(page.getByText('已不在 B 站列表')).toHaveCount(1);
  expect(remoteCalls.slice(-1)).toEqual(['true']);

  const added: { media_id: number; monitored: boolean }[] = [];
  await routeApi(
    page,
    'POST',
    (u) => u.pathname === '/api/folders',
    (route) => {
      const values = route.request().postDataJSON() as { media_id: number; monitored: boolean };
      added.push(values);
      return json(
        route,
        {
          ...local.folders[0],
          media_id: values.media_id,
          title: '新收藏夹',
          monitored: values.monitored,
          ...(values.monitored ? { job: { id: 99, status: 'queued', priority: 0 } } : {}),
        },
        201,
      );
    },
  );
  await page.getByRole('button', { name: '添加收藏夹', exact: true }).click();
  const addForm = page.getByRole('form', { name: '添加收藏夹' });
  await expect(addForm.getByLabel('开启同步')).not.toBeChecked();
  const field = addForm.getByLabel('收藏夹 ID 或链接');
  await field.fill('abc');
  await expect(addForm.getByRole('button', { name: '添加' })).toBeDisabled();
  await field.fill('1002');
  await expect(addForm.getByRole('alert')).toContainText('已在列表中');
  await addForm.getByText('取消').click();
  await page.getByRole('button', { name: '放弃修改' }).click();
  await page.getByRole('button', { name: '添加收藏夹', exact: true }).click();
  await expect(field).toHaveValue('');
  await field.fill('https://space.bilibili.com/123/favlist?fid=3003');
  await addForm.getByRole('button', { name: '添加' }).click();
  await expect(page.getByRole('status').filter({ hasText: '已添加' })).toHaveText('已添加「新收藏夹」');
  expect(added).toEqual([{ media_id: 3003, monitored: false }]);

  await page.getByRole('button', { name: '添加收藏夹', exact: true }).click();
  await expect(addForm.getByLabel('开启同步')).not.toBeChecked();
  await field.fill('3004');
  await addForm.getByLabel('开启同步').check();
  await addForm.getByRole('button', { name: '添加' }).click();
  await expect(page.getByRole('status').filter({ hasText: '已添加' })).toHaveText(
    '已添加「新收藏夹」，已加入同步任务 #99',
  );
  expect(added).toEqual([
    { media_id: 3003, monitored: false },
    { media_id: 3004, monitored: true, since: expect.any(String) },
  ]);
  await page.getByRole('button', { name: '添加收藏夹', exact: true }).click();
  await expect(addForm.getByLabel('开启同步')).not.toBeChecked();
});

test('settings: validation, save survives reload, reset to env', async ({ page, seed }) => {
  await page.setViewportSize({ width: 1440, height: 940 });
  await openLoggedIn(page, seed.password, '/admin/settings');
  const group = (name: string) =>
    page.getByRole('navigation', { name: '设置分组' }).getByRole('button', { name }).click();
  const input = (name: string) => page.getByLabel(name, { exact: true });
  const save = page.getByRole('button', { name: '保存设置' });
  await group('同步与刷新');
  const poll = input('收藏夹轮询间隔');
  await expect(poll).toHaveValue('30');
  await poll.fill('5');
  await expect(page.getByText('不能小于 10m')).toBeVisible();
  await group('下载与限流');
  await expect(save).toBeDisabled();
  await expect(input('下载间隔')).toHaveValue('10');
  await page.getByRole('button', { name: '添加时段' }).click();
  await input('时段 1 开始').fill('23:00');
  await expect(page.getByText('次日结束')).toBeVisible();
  await input('下载间隔').fill('15');
  await input('并发下载数').fill('2');
  await input('带宽上限').fill('5');
  await group('下载画质');
  await input('清晰度策略').selectOption('max:720p');
  await input('下载 HDR / 杜比视界').check();
  await group('存储管理');
  await expect(input('最低剩余比例')).toHaveValue('10');
  await expect(input('最低剩余容量')).toHaveValue('50');
  await input('最低剩余比例').fill('0');
  await input('最低剩余容量').fill('0');
  await group('同步与刷新');
  await expect(poll).toHaveValue('5');
  await poll.fill('45');
  await input('回填历史弹幕').uncheck();
  await save.click();
  await expect(page.getByRole('status')).toHaveText('已保存 10 项设置');
  const disk = (await (await page.request.get('/api/stats')).json()).storage.disk;
  expect([disk.min_free_ratio, disk.min_free_bytes, disk.low]).toEqual([0, 0, false]);
  await page.reload();
  await expect(poll).toHaveValue('45');
  await expect(input('回填历史弹幕')).not.toBeChecked();
  await expect(save).toHaveCount(0);
  await group('下载与限流');
  await expect(input('时段 1 开始')).toHaveValue('23:00');
  await expect(input('下载间隔')).toHaveValue('15');
  await expect(input('并发下载数')).toHaveValue('2');
  await expect(input('带宽上限')).toHaveValue('5');
  await expect(input('带宽上限单位')).toHaveValue('MB');
  await group('下载画质');
  await expect(input('清晰度策略')).toHaveValue('max:720p');
  await expect(input('下载 HDR / 杜比视界')).toBeChecked();
  await group('同步与刷新');
  const row = page.locator('.st-row').filter({ has: poll });
  await row.getByRole('button', { name: '恢复默认' }).click();
  await expect(poll).toHaveValue('30');
  await page.getByRole('button', { name: '放弃修改' }).click();
  await expect(poll).toHaveValue('45');
  await row.getByRole('button', { name: '恢复默认' }).click();
  await save.click();
  await expect(page.getByRole('status')).toHaveText('已保存 1 项设置');
  await expect(row.getByText('恢复默认')).toHaveCount(0);
  await expect(poll).toHaveValue('30');
});

test('settings: mobile drafts and private preview', async ({ page, seed }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openLoggedIn(page, seed.password, '/admin/settings');
  const picker = page.getByRole('combobox', { name: '设置分组' });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    for (const id of ['appearance', '0', '1', '3', '4', '5']) {
      await picker.selectOption(id);
      await expect(page.locator('.st-panel h2')).toHaveText(
        ['下载画质', '下载与限流', '', '同步与刷新', '存储管理', '网络与通知'][Number(id)] ?? '外观与显示',
      );
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  }
  await page.getByLabel('告警 Webhook').fill('https://example.org/private');
  await picker.selectOption('0');
  await page.getByRole('button', { name: '上移 HEVC' }).click();
  await page.getByRole('button', { name: '2 项修改' }).click();
  await expect(page.locator('.st-review')).not.toContainText('private');
  await expect(page.locator('.st-review')).toContainText('HEVC → AVC');
  await page.getByRole('button', { name: '放弃修改' }).click();
  await expect(page.getByRole('button', { name: '保存设置' })).toHaveCount(0);
});

test('jobs: responsive queue and details', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/admin/jobs');
  const table = page.getByRole('table', { name: '任务列表' });
  await expect(table.getByText('元数据刷新').first()).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const width of [1440, 963, 768, 390, 320]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 940 });
    expect(await table.evaluate((t) => t.scrollWidth <= t.clientWidth + 2)).toBeTruthy();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (width === 1440 || width === 390)
      await page.screenshot({ path: 'test-results/jobs-' + width + '.jpg', quality: 93, animations: 'disabled' });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await table.getByText('元数据刷新').first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.screenshot({ path: 'test-results/jobs-detail.jpg', quality: 93, animations: 'disabled' });
});

test('jobs: filter, retry and cancel', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/admin/jobs');
  const table = page.getByRole('table', { name: '任务列表' });
  const tabs = page.getByRole('group', { name: '任务状态' });
  const keyword = page.getByLabel('任务关键词');
  await keyword.fill('多P与换源');
  await keyword.press('Enter');
  await expect(table.locator('tbody tr')).toHaveCount(3);
  await page.reload();
  await expect(keyword).toHaveValue('多P与换源');
  await page.getByRole('button', { name: '重置筛选' }).click();
  await tabs.getByText('失败', { exact: true }).click();
  await expect(table.getByTestId('job-status')).toHaveText(['失败', '失败']);
  await table.getByText('元数据刷新').first().click();
  const drawer = page.getByRole('dialog');
  await expect(drawer).toContainText(`bilibili error -404 ${seed.xss}`);
  await page.keyboard.press('Escape');
  await tabs.getByText('全部', { exact: true }).click();
  await expect(tabs.getByText('全部', { exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('优先级', { exact: true }).selectOption('1');
  await expect(table.locator('tbody tr').filter({ hasNotText: 'P1 下载' })).toHaveCount(0);
  await expect(table.locator('tbody tr').filter({ hasText: seed.videos.pending })).toHaveCount(1);
  await page.getByLabel('优先级', { exact: true }).selectOption('');

  const failed = table.getByRole('row').filter({ hasText: '元数据刷新' }).filter({ hasText: seed.videos.deleted });
  await expect(failed.getByTestId('job-status')).toHaveText('失败');
  await failed.getByRole('button', { name: '重试' }).click();
  await expect(page.getByRole('status')).toHaveText(/^任务 #\d+ 已重新排队$/);
  await expect(failed.getByTestId('job-status')).toHaveText('排队中');
  await expect(failed.getByRole('button', { name: '重试' })).toHaveCount(0);

  await failed.getByRole('button', { name: '取消' }).click();
  await page.getByRole('button', { name: '确认取消' }).click();
  await expect(page.getByRole('status')).toHaveText(/^任务 #\d+ 已取消$/);
  await expect(failed.getByTestId('job-status')).toHaveText('已取消');
  await expect(failed.getByRole('button', { name: '重试' })).toBeVisible();

  await tabs.getByText('已取消', { exact: true }).click();
  await expect(table.getByRole('row').filter({ hasText: seed.videos.deleted })).toHaveCount(1);
});

test('logs: level and time filters, messages as text', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/admin/logs');
  const table = page.getByRole('table', { name: '日志' });
  await expect(table.getByText('job 2 download succeeded')).toBeVisible();
  await expect(table.getByText('rate limited, backing off')).toBeVisible();

  await page.getByRole('button', { name: '筛选', exact: true }).click();
  await page.screenshot({ path: 'test-results/logs-filters.jpg', quality: 94 });
  await page.getByLabel('最低级别').selectOption('ERROR');
  await expect(table.getByText(`job 3 meta_refresh failed: ${seed.xss}`)).toBeVisible();
  await expect(table.getByText('rate limited, backing off')).toHaveCount(0);
  await expect(table.locator('.log-level')).toHaveText(
    Array.from({ length: await table.locator('tbody tr').count() }, () => /ERROR|CRITICAL/),
  );

  await page.getByLabel('最低级别').selectOption('WARNING');
  await expect(table.getByText('rate limited, backing off')).toBeVisible();
  await expect(table.getByText('job 2 download succeeded')).toHaveCount(0);

  await page.getByLabel('起始时间').fill('2099-01-01T00:00');
  await expect(page.getByText('没有符合条件的日志。')).toBeVisible();
});

test('tokens: create shows plaintext once, then revoke', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/admin/tokens');
  const table = page.getByRole('table', { name: 'Token 列表' });
  await expect(table.getByRole('row', { name: /油猴脚本/ })).toContainText('有效');
  await expect(table.getByRole('row', { name: /旧手机/ })).toContainText('已撤销');
  await expect(table.getByRole('row', { name: /旧手机/ }).getByRole('button', { name: '撤销' })).toHaveCount(0);

  const form = page.getByRole('form', { name: '创建 Token' });
  await form.getByRole('button', { name: '创建' }).click();
  await expect(form.getByRole('alert')).toHaveText('请填写名称');
  await form.getByLabel('名称').fill('e2e 脚本');
  await form.getByLabel(/us:enqueue/).check();
  await form.getByRole('button', { name: '创建' }).click();
  const plaintext = await form.getByLabel('新 Token').inputValue();
  expect(plaintext).toMatch(/^ba_[\w-]{20,}$/);
  const row = table.getByRole('row', { name: /e2e 脚本/ });
  await expect(row).toContainText('us:enqueue, us:read');
  await expect(row).toContainText('有效');

  await page.reload();
  await expect(row).toBeVisible();
  await expect(page.getByLabel('新 Token')).toHaveCount(0);
  await expect(page.getByText(plaintext)).toHaveCount(0);

  await row.getByRole('button', { name: '撤销' }).click();
  const revoke = page.getByRole('dialog', { name: '撤销 Token' });
  await expect(revoke).toContainText('脚本和签名链接将立即失效');
  await revoke.getByRole('button', { name: '取消', exact: true }).click();
  await expect(row).toContainText('有效');
  await row.getByRole('button', { name: '撤销' }).click();
  await revoke.getByRole('button', { name: '确认撤销' }).click();
  await expect(page.getByRole('status')).toHaveText('已撤销「e2e 脚本」');
  await expect(row).toContainText('已撤销');
  await expect(row.getByRole('button', { name: '撤销' })).toHaveCount(0);
});

test('logs: readable at wide and narrow widths with searchable details', async ({ page, seed }) => {
  await openLoggedIn(page, seed.password, '/admin/logs');
  const table = page.getByRole('table', { name: '日志' });
  await expect(table.getByText('job 2 download succeeded')).toBeVisible();
  for (const width of [1440, 768, 579, 390, 320]) {
    await page.setViewportSize({ width, height: width === 390 ? 800 : 900 });
    await expect(table).toBeVisible();
    await page.screenshot({ path: 'test-results/logs-' + width + '.jpg', quality: 94, animations: 'disabled' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const message = table.getByText('job 2 download succeeded');
    expect((await message.boundingBox())!.width).toBeGreaterThan(200);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: /错误 1|错误1/ }).click();
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await table.getByText(/job 3 meta_refresh/).click();
  const dialog = page.getByRole('dialog', { name: '日志详情' });
  await expect(dialog).toContainText(seed.xss);
  await expect(dialog.getByRole('link', { name: /查看任务/ })).toHaveAttribute('href', '/admin/jobs?q=%233');
  expect((await dialog.boundingBox())!.width).toBeGreaterThan(385);
  await page.screenshot({ path: 'test-results/logs-sheet.jpg', quality: 94 });
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: '重置筛选' }).click();
  await page.getByLabel('搜索日志').fill('backing');
  await expect(table.locator('tbody tr')).toHaveCount(1);
  await page.reload();
  await expect(page.getByLabel('搜索日志')).toHaveValue('backing');
  await page.getByLabel('日志来源').selectOption('bili_archive.runtime.worker');
  await expect(page.getByText('没有符合条件的日志。')).toBeVisible();
  await page.getByRole('button', { name: '清除筛选' }).click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await table.getByRole('button', { name: '查看日志详情 1', exact: true }).click();
  await expect(dialog).toBeVisible();
  await page.screenshot({ path: 'test-results/logs-detail.jpg', quality: 94 });
});
test('logs: keeps place on refresh, handles long traces and invalid dates', async ({ page, seed }) => {
  const items = Array.from({ length: 52 }, (_, i) => ({
    ts: new Date(Date.now() - i * 1000).toISOString(),
    level: 'INFO',
    logger: 'archive.worker',
    message: 'record ' + i,
    extra: { job_id: i + 1 },
    exc: 'trace\n' + 'a'.repeat(800),
  }));
  await openLoggedIn(page, seed.password, '/admin/logs');
  await page.route('**/api/logs?*', (route) => route.fulfill({ json: { items } }));
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await page.getByRole('button', { name: '下一页' }).click();
  await expect(page.getByText('record 50', { exact: true })).toBeVisible();
  items.unshift({ ...items[0]!, message: 'new log' });
  await page.getByLabel('自动刷新').selectOption('5');
  await expect(page.getByText(/有 1 条新日志/)).toBeVisible({ timeout: 8500 });
  await expect(page.getByText('record 50', { exact: true })).toBeVisible();
  await page.getByText(/有 1 条新日志/).click();
  await page.getByText('new log', { exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '日志详情' });
  await expect(dialog).toContainText('异常堆栈');
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.keyboard.press('Escape');
  await page.getByLabel('时间范围').selectOption('custom');
  await page.getByLabel('起始时间').fill('2026-12-14T00:00');
  await page.getByLabel('结束时间').fill('2026-12-12T00:00');
  await expect(page.getByRole('alert')).toContainText('结束时间不能早于起始时间');
});

test('logs: phone shows messages without sideways scrolling and handles an unavailable log file', async ({
  page,
  seed,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openLoggedIn(page, seed.password, '/admin/logs');
  const table = page.getByRole('table', { name: '日志' });
  await expect(table.getByText('job 2 download succeeded')).toBeInViewport();
  await expect(page.locator('.topbar')).toHaveCount(1);
  expect(await table.evaluate((el) => el.clientWidth)).toEqual(await table.evaluate((el) => el.scrollWidth));
  await page.screenshot({ path: 'test-results/logs-phone.jpg', quality: 94 });
  await page.route('**/api/logs?*', (route) => route.abort(), { times: 1 });
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('读取失败');
  await page.getByRole('button', { name: '重试' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(table.getByText('job 2 download succeeded')).toBeVisible();
});
