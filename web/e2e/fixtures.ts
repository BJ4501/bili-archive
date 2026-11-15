import { test as base, expect, type Page } from '@playwright/test';
import { seedInfo, type SeedInfo } from './env';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);

declare global {
  interface Window {
    __xss?: unknown;
  }
}

interface Fixtures {
  externalRequests: string[];
  xssGuard: void;
  seed: SeedInfo;
}

export const test = base.extend<Fixtures>({
  externalRequests: [
    async ({ context }, use) => {
      const blocked: string[] = [];
      await context.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (LOCAL_HOSTS.has(url.hostname)) return route.continue();
        blocked.push(url.href);
        return route.abort('blockedbyclient');
      });
      await use(blocked);
      expect(blocked, 'requests to non-local hosts').toEqual([]);
    },
    { auto: true },
  ],
  xssGuard: [
    async ({ page }, use) => {
      await use();
      if (!page.isClosed()) {
        expect(await page.evaluate(() => window.__xss), 'injected UGC executed').toBeUndefined();
      }
    },
    { auto: true },
  ],
  seed: async ({}, use) => {
    await use(seedInfo());
  },
});

export { expect };

export async function loginAs(page: Page, password: string): Promise<void> {
  await page.getByLabel('管理员密码').fill(password);
  await page.getByRole('button', { name: '登录' }).click();
}

export async function expectLoginRedirect(page: Page, next: string): Promise<void> {
  await expect(page).toHaveURL((url) => url.pathname === '/login' && url.searchParams.get('next') === next);
}

export async function openLoggedIn(page: Page, password: string, path: string): Promise<void> {
  await page.goto(path);
  await expect(page).toHaveURL(/\/login/);
  await loginAs(page, password);
  await expect(page).toHaveURL(path);
}
