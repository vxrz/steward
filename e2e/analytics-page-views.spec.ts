import type { Browser, BrowserContext, Page, Request } from '@playwright/test';
import { test, expect } from './support/fixtures';
import { PROCESS } from './support/env';
import { settle } from './support/axe';
import { sessionState, ISOLATED_SETUP_MS, startIsolatedServer, type IsolatedServer } from './support/server';

/**
 * Page views of usage analytics (ADR 0043, #340): while the module is on, the web app sends the route template of each
 * navigation to /api/analytics/collect – never the address – and nothing for a page whose module is off. With the
 * module off it makes no request at all. Switching the module changes the whole installation: a server of its own.
 */

test.describe('page views of usage analytics (own server)', () => {
  test.describe.configure({ mode: 'serial' });
  let srv: IsolatedServer;
  const contexts: BrowserContext[] = [];
  test.beforeAll(async () => {
    test.setTimeout(ISOLATED_SETUP_MS);
    srv = await startIsolatedServer({ demo: true });
    await srv.api('POST', '/demo/setup', {});
  });
  test.afterAll(async () => {
    for (const c of contexts) await c.close().catch(() => undefined);
    await srv?.stop();
  });

  async function open(browser: Browser): Promise<{ page: Page; views: () => string[]; requests: () => string[] }> {
    const ctx = await browser.newContext({
      baseURL: srv.baseURL,
      serviceWorkers: 'block',
      locale: 'en-GB',
      viewport: { width: 1280, height: 900 },
      storageState: sessionState(srv.baseURL, srv.adminCookie, srv),
    });
    contexts.push(ctx);
    const page = await ctx.newPage();
    const sent: Request[] = [];
    page.on('request', (r) => {
      if (r.url().includes('/api/analytics/')) sent.push(r);
    });
    return {
      page,
      // the beacons: POST /api/analytics/collect with {route}
      views: () =>
        sent
          .filter((r) => r.method() === 'POST' && r.url().endsWith('/api/analytics/collect'))
          .map((r) => String((r.postDataJSON() as { route: string }).route)),
      requests: () => sent.map((r) => `${r.method()} ${new URL(r.url()).pathname}`),
    };
  }

  test('module off: the web app makes no analytics request at all', async ({ browser }) => {
    const { page, views, requests } = await open(browser);
    expect(
      ((await srv.api('GET', '/settings/modules')) as { modules: { id: string; enabled: boolean }[] }).modules.find((m) => m.id === 'analytics')?.enabled,
    ).toBe(false);
    await page.goto('/runs');
    await settle(page);
    await page.goto(`/processes/${PROCESS.healthCheck}`);
    await settle(page);
    await page.goto('/settings/modules');
    await settle(page);
    expect(views()).toEqual([]);
    expect(requests()).toEqual([]);
  });

  test('module on: one template per navigation, never the address; none for a page of a module that is off', async ({ browser }) => {
    test.setTimeout(120_000);
    await srv.api('PUT', '/settings/modules/analytics', { enabled: true, profile: 'internal-betrvg' });
    const { page, views } = await open(browser);
    await page.goto('/runs');
    await expect.poll(views).toEqual(['/runs']);
    // an address with an id is reported as its template
    await page.goto(`/processes/${PROCESS.healthCheck}`);
    await expect.poll(views).toEqual(['/runs', '/processes/:id']);
    // inside the app (no reload): one view per navigation
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Processes' }).click();
    await expect.poll(views).toEqual(['/runs', '/processes/:id', '/processes']);
    await page.goto('/settings/modules');
    await expect.poll(views).toEqual(['/runs', '/processes/:id', '/processes', '/settings/:area']);
    // the page of a module that is off is not sent (Costs), the next page is
    await srv.api('PUT', '/settings/modules/costs', { enabled: false });
    await page.goto('/costs');
    await settle(page);
    await page.goto('/services');
    await expect.poll(views).toEqual(['/runs', '/processes/:id', '/processes', '/settings/:area', '/services']);
    for (const v of views()) expect(v).not.toContain(PROCESS.healthCheck);
    await srv.api('PUT', '/settings/modules/costs', { enabled: true });
  });

  test('a status viewer: each status page looked at counts as /status-pages/:id', async ({ browser }) => {
    test.setTimeout(120_000);
    const service = (await srv.api('POST', '/services', { name: 'Invented press line', owners: [] })) as { id: string };
    const statusPage = (await srv.api('POST', '/status-pages', { title: 'Press line status', serviceIds: [service.id] })) as { id: string };
    const password = 'Temporary-password-1';
    await srv.api('POST', '/users', { username: 'stan-status', displayName: 'Stan Status', roles: ['status'], password });
    const login = await fetch(`${srv.baseURL}/api/auth/login`, {
      method: 'POST',
      headers: { 'x-sm-client': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'stan-status', password }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const keys = { sessionKey: login.headers.get('x-sm-session-key') ?? '', linkKey: login.headers.get('x-sm-link-key') ?? '' };
    // the temporary password changed through the API: the session stays
    const changed = await fetch(`${srv.baseURL}/api/auth/password`, {
      method: 'POST',
      headers: { 'x-sm-client': '1', 'content-type': 'application/json', cookie, 'x-sm-session': keys.sessionKey },
      body: JSON.stringify({ current: password, next: 'Own password of Stan 2' }),
    });
    expect(changed.status).toBe(200);
    const ctx = await browser.newContext({
      baseURL: srv.baseURL,
      serviceWorkers: 'block',
      locale: 'en-GB',
      viewport: { width: 1280, height: 900 },
      storageState: sessionState(srv.baseURL, cookie, keys),
    });
    contexts.push(ctx);
    const page = await ctx.newPage();
    const views: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/api/analytics/collect')) views.push(String((r.postDataJSON() as { route: string }).route));
    });
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await expect.poll(() => views).toEqual(['/status-pages/:id']);
    for (const v of views) expect(v).not.toContain(statusPage.id);
  });

  test('switched off again: the web app stops sending', async ({ browser }) => {
    await srv.api('PUT', '/settings/modules/analytics', { enabled: false });
    const { page, views, requests } = await open(browser);
    await page.goto('/runs');
    await settle(page);
    await page.goto('/services');
    await settle(page);
    expect(views()).toEqual([]);
    expect(requests()).toEqual([]);
  });
});
