import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { sessionState, startIsolatedServer } from '../support/server';

/**
 * The screenshots of docs/ANALYTICS-WALKTHROUGH.md: a demo server of its own, usage analytics switched on under
 * internal-betrvg, the demo data loaded (which records the invented history, server/src/analytics/demo.ts), then the
 * four questions on the dashboard. Desktop width, light scheme, English. Not part of `npm run test:ui`:
 * `npm run docs:analytics-screenshots` (after `npm run build`).
 */

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../docs/images/analytics');
const VIEWPORT = { width: 1280, height: 900 };

test('the four questions of the usage analytics walkthrough', async ({ browser }) => {
  const srv = await startIsolatedServer({ demo: true });
  try {
    await srv.api('PUT', '/settings/modules/analytics', { enabled: true, profile: 'internal-betrvg' });
    await srv.api('POST', '/demo/setup', {});
    const context = await browser.newContext({
      baseURL: srv.baseURL,
      viewport: VIEWPORT,
      deviceScaleFactor: 1,
      colorScheme: 'light',
      locale: 'en-GB',
      storageState: sessionState(srv.baseURL, srv.adminCookie, srv),
    });
    const page = await context.newPage();
    await page.addInitScript(() => localStorage.setItem('steward.language', 'en'));
    await page.goto('/system/analytics');
    const board = page.locator('zaehlwerk-dashboard');
    const shot = async (name: string) => {
      // the page settles before the picture: no loading state, no moving charts
      await expect(board.getByText(/loading/i)).toHaveCount(0);
      await page.waitForTimeout(800);
      await page.screenshot({ path: path.join(OUT, `${name}.png`), clip: { x: 0, y: 0, ...VIEWPORT } });
    };

    // 1. which areas are used
    await board.getByRole('tab', { name: 'Pages' }).click();
    await expect(board.getByText('/runs/:id').first()).toBeVisible();
    await shot('which-areas');

    // 2. how runs start: the event, by trigger and by way
    await board.getByRole('tab', { name: 'Events' }).click();
    await board.getByText('process.run_started', { exact: true }).first().click();
    await expect(board.getByRole('region', { name: 'By trigger' })).toBeVisible();
    await shot('how-runs-start');
    // opening an event filters the board by it: the filter goes before the next event is opened
    await board.getByRole('button', { name: 'Remove filter Event: process.run_started' }).click();
    await board.getByText('process.run_started_automatically', { exact: true }).first().click();
    await expect(board.getByRole('rowheader', { name: 'schedule' })).toHaveCount(1, { timeout: 30_000 });
    await shot('runs-starting-on-their-own');

    // 3. how far set-up gets: the set-up steps are recorded once, by one person, so they stay below k – the dashboard
    // lists them as known events with no row
    await board.getByRole('tab', { name: 'Unused' }).click();
    await expect(board.getByText('/plant/map', { exact: true })).toBeVisible();
    // 4. what is never used (or used by fewer than k people on every day): the known pages with no row
    await shot('never-used');
    await board.getByRole('button', { name: 'Events', exact: true }).click();
    await expect(board.getByText('setup.first_platform', { exact: true })).toBeVisible();
    await shot('set-up-steps');
  } finally {
    await srv.stop();
  }
});
