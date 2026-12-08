import type { Browser, BrowserContext, Page } from '@playwright/test';
import { test, expect } from './support/fixtures';
import { USERS } from './support/env';
import { expectAccessible, settle } from './support/axe';
import { expectNoHorizontalScroll } from './support/helpers';
import { sessionState, ISOLATED_SETUP_MS, startIsolatedServer, type IsolatedServer } from './support/server';

/**
 * The usage analytics page (ADR 0043, #340): System → Usage analytics embeds Zählwerk's dashboard component, served by
 * Steward's own server, in Steward's look and language – for administrators, while the module is on. A viewer and a
 * team auditor get neither the entry nor the page nor the figures. The switch dialog says what a profile stores and
 * that the works council may have to agree. Switching the module changes the whole installation: a server of its own.
 */

test.describe('usage analytics page (own server)', () => {
  test.describe.configure({ mode: 'serial' });
  let srv: IsolatedServer;
  const contexts: BrowserContext[] = [];
  const others: Record<string, { cookie: string; keys: { sessionKey: string; linkKey: string } }> = {};
  const PASSWORD = 'Own-e2e-password-1';

  /** A user of its own with a session (the first password is changed at the first sign-in). */
  async function newUser(username: string, roles: string[]): Promise<void> {
    await srv.api('POST', '/users', { username, displayName: username, roles, password: PASSWORD });
    const login = await fetch(`${srv.baseURL}/api/auth/login`, {
      method: 'POST',
      headers: { 'x-sm-client': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ username, password: PASSWORD }),
    });
    expect(login.ok).toBeTruthy();
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const keys = { sessionKey: login.headers.get('x-sm-session-key')!, linkKey: login.headers.get('x-sm-link-key')! };
    const change = await fetch(`${srv.baseURL}/api/auth/password`, {
      method: 'POST',
      headers: { 'x-sm-client': '1', 'content-type': 'application/json', cookie, 'x-sm-session': keys.sessionKey },
      body: JSON.stringify({ current: PASSWORD, next: 'Own-e2e-password-2' }),
    });
    expect(change.ok).toBeTruthy();
    others[username] = { cookie, keys };
  }

  test.beforeAll(async () => {
    test.setTimeout(ISOLATED_SETUP_MS);
    srv = await startIsolatedServer({ demo: true });
    await srv.api('POST', '/demo/setup', {});
    await newUser('vicky-viewer', ['viewer']);
    // a team auditor: auditor in a team only, no instance role beyond viewer
    await newUser('tara-team-auditor', ['viewer']);
    await srv.api('POST', '/teams', { name: 'Invented audit office', members: ['tara-team-auditor'], memberRoles: { 'tara-team-auditor': ['auditor'] } });
  });
  test.afterAll(async () => {
    for (const c of contexts) await c.close().catch(() => undefined);
    await srv?.stop();
  });

  async function open(
    browser: Browser,
    as: 'admin' | string = 'admin',
    o: { lang?: 'en' | 'de'; viewport?: { width: number; height: number }; dark?: boolean } = {},
  ): Promise<Page> {
    const state = as === 'admin' ? sessionState(srv.baseURL, srv.adminCookie, srv) : sessionState(srv.baseURL, others[as]!.cookie, others[as]!.keys);
    const ctx = await browser.newContext({
      baseURL: srv.baseURL,
      serviceWorkers: 'block',
      locale: o.lang === 'de' ? 'de-DE' : 'en-GB',
      viewport: o.viewport ?? { width: 1280, height: 900 },
      colorScheme: o.dark ? 'dark' : 'light',
      storageState: state,
    });
    contexts.push(ctx);
    const page = await ctx.newPage();
    if (o.lang) await page.addInitScript((lang) => localStorage.setItem('steward.language', lang), o.lang);
    return page;
  }
  const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Main navigation' });
  const analyticsOn = async () =>
    ((await srv.api('GET', '/settings/modules')) as { modules: { id: string; enabled: boolean }[] }).modules.find((m) => m.id === 'analytics')?.enabled;

  test('off: no entry in the sidebar, and the page says the module is off', async ({ browser }) => {
    expect(await analyticsOn()).toBe(false);
    const page = await open(browser);
    // the Admin group is open on a page of its own (Settings), so its entries are there to be counted
    await page.goto('/settings/modules');
    await settle(page);
    await expect(sidebar(page).getByRole('link', { name: 'System status' })).toBeVisible();
    await expect(sidebar(page).getByRole('link', { name: 'Usage analytics' })).toHaveCount(0);
    await page.goto('/system/analytics');
    await expect(page.getByTestId('module-off')).toBeVisible();
    await expect(page.locator('zaehlwerk-dashboard')).toHaveCount(0);
  });

  test('the switch dialog names the profile and what it stores, and the works council; switching on shows the entry', async ({ browser }) => {
    test.setTimeout(120_000);
    const page = await open(browser);
    await page.goto('/settings/modules');
    const row = page.getByTestId('module-analytics');
    await row.getByRole('switch', { name: 'Switch Usage analytics on' }).click({ force: true });
    const dialog = page.getByRole('dialog', { name: 'Switch on usage analytics' });
    await expect(dialog).toBeVisible();
    // the profile to choose, and what it stores
    await expect(dialog.getByTestId('analytics-profile-internal-betrvg')).toBeChecked();
    const table = dialog.getByTestId('analytics-profile-table-internal-betrvg');
    await expect(table).toContainText('Raw events kept');
    await expect(table).toContainText('until day close');
    await dialog.getByTestId('analytics-profile-product').check();
    await expect(dialog.getByTestId('analytics-profile-table-product')).toContainText('30 days');
    // the works council, and where to read more
    await expect(dialog).toContainText("works council's co-determination");
    await expect(dialog.getByTestId('analytics-switch-docs')).toHaveAttribute('href', /docs\/MODULES\.md#usage-analytics$/);
    // the generated works-agreement annex of the chosen profile, in the language of the UI, in a new tab
    const annex = dialog.getByTestId('analytics-switch-annex');
    await expect(annex).toHaveAttribute('href', /\/blob\/(HEAD|[0-9a-f]{7,40})\/docs\/analytics-annex\/product\.en\.md$/);
    await expect(annex).toHaveAttribute('target', '_blank');
    await expect(annex).toHaveAttribute('rel', /noopener/);
    await expectAccessible(page, 'usage analytics switch dialog');
    await dialog.getByTestId('analytics-profile-internal-betrvg').check();
    await dialog.getByTestId('analytics-switch-confirm').click();
    await expect(dialog).toBeHidden();
    await expect.poll(analyticsOn).toBe(true);
    await expect(sidebar(page).getByRole('link', { name: 'Usage analytics' })).toBeVisible();
  });

  test('loading the demo data with the module on fills the dashboard: page views and run starts, not the empty state', async ({ browser }) => {
    test.setTimeout(120_000);
    // the demo was loaded before the switch-on; loading it again records the invented history (analytics/demo.ts)
    await srv.api('POST', '/demo/setup', {});
    const page = await open(browser);
    await page.goto('/system/analytics');
    const board = page.locator('zaehlwerk-dashboard');
    await board.getByRole('tab', { name: 'Pages' }).click();
    await expect(board.getByText('/runs/:id').first()).toBeVisible();
    await expect(board.getByText('/processes', { exact: true }).first()).toBeVisible();
    await board.getByRole('tab', { name: 'Events' }).click();
    await board.getByText('process.run_started', { exact: true }).first().click();
    const byTrigger = board.getByRole('table', { name: 'By trigger' });
    await expect(byTrigger.getByText('manual', { exact: true })).toBeVisible();
    // runs that start on their own: no person, so shown on every day whatever k is
    // opening an event filters the board by it: the filter goes before the next event is opened
    await board.getByRole('button', { name: 'Remove filter Event: process.run_started' }).click();
    await board.getByText('process.run_started_automatically', { exact: true }).first().click();
    await expect(board.getByRole('rowheader', { name: 'schedule' })).toHaveCount(1, { timeout: 30_000 });
    // a page nobody opens is not listed as used, but as unused
    await board.getByRole('tab', { name: 'Unused' }).click();
    await expect(board.getByText('/plant/map', { exact: true })).toBeVisible();
  });

  test("an administrator opens the page: the component, in the app's look, with the app's language and scheme", async ({ browser }) => {
    test.setTimeout(120_000);
    const page = await open(browser);
    await page.goto('/settings/modules');
    await sidebar(page).getByRole('link', { name: 'Usage analytics' }).click();
    await expect(page).toHaveURL(/\/system\/analytics$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Usage analytics' })).toBeVisible();
    const board = page.locator('zaehlwerk-dashboard');
    await expect(board).toBeVisible();
    // the page title is the only heading, and it names the dashboard's region
    await expect(board).toHaveAttribute('no-heading', '');
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expect(page.locator('main').getByRole('heading', { level: 2 })).toHaveCount(0);
    // (the component draws its region as a `main` landmark, named by the title through aria-labelledby)
    await expect(board.getByRole('main', { name: 'Usage analytics' })).toBeVisible();
    await expect(board).toHaveAttribute('locale', 'en');
    await expect(board).toHaveAttribute('theme', 'light');
    // the component asked the query API (with the session) and drew its answer: no error state
    await expect(board.locator('[role="alert"]')).toHaveCount(0);
    // the --zw-* variables follow Mantine's theme
    const mapped = await board.evaluate((el) => {
      const root = getComputedStyle(document.documentElement);
      const own = getComputedStyle(el);
      return {
        surface: [own.getPropertyValue('--zw-surface').trim(), root.getPropertyValue('--mantine-color-body').trim()],
        text: [own.getPropertyValue('--zw-text').trim(), root.getPropertyValue('--mantine-color-text').trim()],
        font: [own.getPropertyValue('--zw-font').trim(), root.getPropertyValue('--mantine-font-family').trim()],
      };
    });
    for (const [mine, theirs] of Object.values(mapped)) {
      expect(theirs).not.toBe('');
      expect(mine).toBe(theirs);
    }
    await expectAccessible(page, 'usage analytics page');
    // dark scheme: the component follows
    await page.getByRole('button', { name: 'Toggle colour scheme' }).click();
    await expect(board).toHaveAttribute('theme', 'dark');
    await expectAccessible(page, 'usage analytics page, dark');
  });

  test('in German, and on a phone', async ({ browser }) => {
    const page = await open(browser, 'admin', { lang: 'de', viewport: { width: 390, height: 844 } });
    await page.goto('/system/analytics');
    await expect(page.getByRole('heading', { level: 1, name: 'Nutzungsanalyse' })).toBeVisible();
    await expect(page.locator('zaehlwerk-dashboard')).toHaveAttribute('locale', 'de');
    await settle(page);
    await expectNoHorizontalScroll(page);
    await expectAccessible(page, 'usage analytics page on a phone (de)');
  });

  test('a viewer and a team auditor get no entry, no page and no figures', async ({ browser }) => {
    for (const user of ['vicky-viewer', 'tara-team-auditor']) {
      const page = await open(browser, user);
      await page.goto('/runs');
      await settle(page);
      await expect(sidebar(page).getByRole('link', { name: 'Usage analytics' }), user).toHaveCount(0);
      await page.goto('/system/analytics');
      await expect(page.getByRole('heading', { name: 'Page not found' }), user).toBeVisible();
      await expect(page.locator('zaehlwerk-dashboard'), user).toHaveCount(0);
      // and the server refuses them, whatever the page does
      const res = await page.request.get(`${srv.baseURL}/api/analytics/api/v1/meta`, {
        headers: { 'x-sm-client': '1', 'x-sm-session': others[user]!.keys.sessionKey },
      });
      expect(res.status(), user).toBe(403);
      expect((await page.request.get(`${srv.baseURL}/api/analytics/dashboard.js?_sk=${others[user]!.keys.linkKey}`)).status(), user).toBe(403);
    }
  });

  test('switched off again: the entry is gone and the page says so', async ({ browser }) => {
    await srv.api('PUT', '/settings/modules/analytics', { enabled: false });
    const page = await open(browser);
    await page.goto('/settings/modules');
    await settle(page);
    await expect(sidebar(page).getByRole('link', { name: 'System status' })).toBeVisible();
    await expect(sidebar(page).getByRole('link', { name: 'Usage analytics' })).toHaveCount(0);
    await page.goto('/system/analytics');
    await expect(page.getByTestId('module-off')).toBeVisible();
    expect(USERS.admin.username).toBe('admin');
  });
});
