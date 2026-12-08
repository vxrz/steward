import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, startTestServer, type TestServer } from './helpers.js';

/**
 * The demo history of usage analytics (ADR 0043, #341): under internal-betrvg Zählwerk shows closed days only and hides
 * rows below k, so loading the demo data records a few weeks of invented use through a temporary instance with its own
 * clock. Nothing is recorded while the module is off; loading twice is safe, also for the runs without a person.
 */

process.env.SM_GATUS_AUTOSTART = '0';
process.env.SM_MONITOR_AUTOSTART = '0';
process.env.SM_MONITOR_DEMO_SIMULATOR = '0';

const ZAEHLWERK = await import('zaehlwerk').then(
  () => true,
  () => false,
);

let s: TestServer;
type Rows = { rows: Record<string, string | number>[] };
const stats = (q: string): Promise<Rows> => s.api('GET', `/analytics/api/v1/stats?${q}`);
const loader = async () => import('../src/analytics/demo.js');

beforeAll(async () => {
  s = await startTestServer();
  await setup(s);
}, 60_000);
afterAll(async () => {
  (await import('../src/jobs/registry.js')).resetJobs();
  await (await import('../src/analytics/instance.js')).closeAnalytics();
  await s?.app.close();
});

describe('module off', () => {
  it('records nothing, creates no tables', async () => {
    expect(await (await loader()).loadAnalyticsDemoHistory()).toBeNull();
    await s.api('POST', '/demo/setup', {});
    const { analyticsTables } = await import('../src/analytics/state.js');
    expect(analyticsTables()).toEqual([]);
  });
});

describe.runIf(ZAEHLWERK)('module on under internal-betrvg', () => {
  it('the dashboard answers: page views per route and run starts by trigger, none for the unused pages', async () => {
    await s.api('PUT', '/settings/modules/analytics', { enabled: true, profile: 'internal-betrvg' });
    const first = await (await loader()).loadAnalyticsDemoHistory();
    expect(first).toMatchObject({ days: 28, skipped: 0 });
    expect(first!.views).toBeGreaterThan(0);

    const views = (await stats('metrics=events&dimension=name&filter.kind=view&period=28d')).rows;
    const byRoute = Object.fromEntries(views.map((r) => [r.name, r.events]));
    expect(Number(byRoute['/runs'])).toBeGreaterThan(0);
    expect(Number(byRoute['/processes'])).toBeGreaterThan(0);
    // opened by too few people on every day (below k), or by nobody: not shown, not told about
    expect(byRoute['/plant/map']).toBeUndefined();
    expect(byRoute['/data-products']).toBeUndefined();
    expect(byRoute['/contacts']).toBeUndefined();

    const starts = (await stats('metrics=events&dimension=prop.trigger&filter.name=process.run_started&period=28d')).rows;
    expect(starts.length).toBeGreaterThan(0);
    expect(starts.map((r) => r['prop.trigger'])).toEqual(['manual']); // a person's start; the others are their own event
    const via = (await stats('metrics=events&dimension=prop.via&filter.name=process.run_started&period=28d')).rows;
    expect(via.map((r) => r['prop.via']).sort()).toEqual(['api', 'ui']); // MCP starts: fewer than k people a day, hidden

    // runs that start on their own have no person: counted exactly, on every day, whatever k is
    const automatic = (await stats('metrics=events&dimension=prop.trigger&filter.name=process.run_started_automatically&period=28d')).rows;
    expect(Object.fromEntries(automatic.map((r) => [r['prop.trigger'], Number(r.events)]))).toEqual({ schedule: 6 * 28, webhook: 3 * 28, monitor: 2 * 28 });
  });

  it('loading twice is safe: closed days stay as they are', async () => {
    const before = JSON.stringify(await stats('metrics=events&dimension=name&period=28d'));
    expect(await (await loader()).loadAnalyticsDemoHistory()).toMatchObject({ days: 0, skipped: 28, views: 0, events: 0 });
    expect(JSON.stringify(await stats('metrics=events&dimension=name&period=28d'))).toBe(before);
  });

  it('in the first minutes after midnight, the day just ended is not recorded: it could not be closed yet', async () => {
    const DAY = 86_400_000;
    const justAfterMidnight = (Math.floor(Date.now() / DAY) + 1) * DAY + 2 * 60_000; // tomorrow 00:02 UTC
    // the 28 days end with the day before the one just ended: today's day stays untouched, every other day was loaded
    expect(await (await loader()).loadAnalyticsDemoHistory(justAfterMidnight)).toMatchObject({ days: 0, skipped: 28, events: 0 });
  });
});
