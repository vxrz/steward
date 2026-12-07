import { PAGE_ROUTES, pageModulesUsable } from '@sm/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, authHeaders, loginCookie, setEnv, setup, startTestServer, type Client, type TestServer } from './helpers.js';

/**
 * Usage analytics (ADR 0043, #338): the module `analytics`, off by default and offered only with the optional package
 * `zaehlwerk`. The profile is chosen at the first switch-on (or pinned by the operator); switching off stops answering,
 * not clean-up; Delete analytics data empties Zählwerk's tables without its code. Every query is audited, with no
 * filter value and no answer.
 */

// the optional package (the CI job with npm ci --omit=optional runs without it: the module is not offered then)
const ZAEHLWERK = await import('zaehlwerk').then(
  () => true,
  () => false,
);

let s: TestServer;
const PW = 'Demo-password-1';
const as = (user: string, opts?: { autoStepUp?: boolean }) => s.as(user, PW, opts);

const status = async (c: Client, method: string, url: string, body?: unknown) => {
  try {
    await c(method, url, body);
    return { status: 200, code: '' };
  } catch (e) {
    const err = e as { status: number; body?: { code?: string } };
    return { status: err.status, code: err.body?.code ?? '' };
  }
};

const db = async () => (await import('../src/db.js')).db();
const tables = async () => (await import('../src/analytics/state.js')).analyticsTables().sort();
const rows = async (table: string) => Number((await db()).get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n);
const view = async () => (await s.api('GET', '/settings/modules')).modules.find((m: { id: string }) => m.id === 'analytics');
const auditOf = async (action: string) =>
  (await s.api('GET', `/audit?action=${action}&limit=50`)) as { action: string; entityType: string; entityId: string; details: any }[];
const job = async () => (await import('../src/analytics/job.js')).runAnalyticsJob();
const deleteData = () => s.api('DELETE', '/settings/analytics/data');

beforeAll(async () => {
  s = await startTestServer();
  await setup(s);
  await s.api('POST', '/demo/setup', {});
});
afterEach(async () => {
  await setEnv({ SM_ANALYTICS: undefined, SM_ANALYTICS_PROFILE: undefined });
});
afterAll(async () => {
  (await import('../src/jobs/registry.js')).resetJobs();
  await (await import('../src/analytics/instance.js')).closeAnalytics();
  await s?.app.close();
});

describe('usage analytics, never switched on', () => {
  it('is off: routes 404, no zw_ tables, the job does nothing', async () => {
    expect(await view()).toMatchObject({ enabled: false, defaultOn: false, profile: null, cleanupBlocked: false });
    expect((await view()).notOffered).toBe(ZAEHLWERK ? undefined : 'packageMissing');
    expect(await status(s.api, 'GET', '/analytics/api/v1/meta')).toEqual({ status: 404, code: 'MODULE_OFF' });
    expect(await status(s.api, 'GET', '/analytics/dashboard.js')).toEqual({ status: 404, code: 'MODULE_OFF' });
    expect((await s.api('GET', '/auth/status')).me.capabilities.modules.analytics).toBe(false);
    expect(await tables()).toEqual([]);
    expect(await job()).toMatch(/no profile stored/);
    expect(await tables()).toEqual([]);
  });

  it.runIf(!ZAEHLWERK)('without the package installed: not offered, switching on refused, deleting harmless', async () => {
    expect(await status(s.api, 'PUT', '/settings/modules/analytics', { enabled: true, profile: 'internal-betrvg' })).toEqual({
      status: 409,
      code: 'ANALYTICS_NOT_OFFERED',
    });
    expect(await deleteData()).toMatchObject({ tables: 0, rows: 0, profile: null });
    expect(await view()).toMatchObject({ enabled: false, notOffered: 'packageMissing', profile: null, cleanupBlocked: false });
  });

  it.runIf(ZAEHLWERK)('is not offered without the package, or with SM_ANALYTICS=off', async () => {
    const state = await import('../src/analytics/state.js');
    state.setZaehlwerkLoaderForTest(() => Promise.reject(new Error('Cannot find package zaehlwerk')));
    try {
      expect(await state.loadZaehlwerk()).toBeNull();
      expect((await view()).notOffered).toBe('packageMissing');
      expect(await status(s.api, 'PUT', '/settings/modules/analytics', { enabled: true, profile: 'internal-betrvg' })).toEqual({
        status: 409,
        code: 'ANALYTICS_NOT_OFFERED',
      });
    } finally {
      state.setZaehlwerkLoaderForTest(null);
      await state.loadZaehlwerk();
    }
    await setEnv({ SM_ANALYTICS: 'off' });
    expect((await view()).notOffered).toBe('disabled');
    expect(await status(s.api, 'PUT', '/settings/modules/analytics', { enabled: true, profile: 'internal-betrvg' })).toEqual({
      status: 409,
      code: 'ANALYTICS_NOT_OFFERED',
    });
    await setEnv({ SM_ANALYTICS: undefined });
    expect((await view()).notOffered).toBeUndefined();
    expect(await tables()).toEqual([]);
  });
});

describe.runIf(ZAEHLWERK)('switching usage analytics on and off', () => {
  it('asks for a profile at the first switch-on, with a step-up, and audits the choice', async () => {
    const admin = await s.as('admin', 'Admin-password-1', { autoStepUp: false });
    await admin('DELETE', '/auth/step-up');
    expect(await status(admin, 'PUT', '/settings/modules/analytics', { enabled: true, profile: 'internal-betrvg' })).toEqual({
      status: 403,
      code: 'STEP_UP_REQUIRED',
    });
    expect(await status(await as('dana'), 'PUT', '/settings/modules/analytics', { enabled: true, profile: 'internal-betrvg' })).toMatchObject({ status: 403 });
    expect(await status(s.api, 'PUT', '/settings/modules/analytics', { enabled: true })).toEqual({ status: 400, code: 'ANALYTICS_PROFILE_REQUIRED' });
    expect(await status(s.api, 'PUT', '/settings/modules/costs', { enabled: true, profile: 'product' })).toEqual({
      status: 400,
      code: 'ANALYTICS_PROFILE_NOT_ACCEPTED',
    });
    expect(await status(s.api, 'PUT', '/settings/modules/analytics', { enabled: true, profile: 'public-site' })).toMatchObject({ status: 400 });
    expect(await tables()).toEqual([]);

    await s.api('PUT', '/settings/modules/analytics', { enabled: true, profile: 'internal-betrvg' });
    expect(await view()).toMatchObject({ enabled: true, profile: 'internal-betrvg' });
    expect((await s.api('GET', '/auth/status')).me.capabilities.modules.analytics).toBe(true);
    // the instance migrated Zählwerk's tables
    expect(await tables()).toEqual(['zw_access_log', 'zw_events', 'zw_meta', 'zw_rollup_day', 'zw_rollup_hour', 'zw_salt']);
    const [chosen] = await auditOf('analytics.profile_chosen');
    expect(chosen).toMatchObject({ entityType: 'module', entityId: 'analytics', details: { profile: 'internal-betrvg', pinned: false } });
    expect((await auditOf('module.enabled')).map((e) => e.entityId)).toContain('module:analytics');
    // the profile is chosen once: changing it means deleting the data
    expect(await status(s.api, 'PUT', '/settings/modules/analytics', { enabled: true, profile: 'product' })).toEqual({
      status: 400,
      code: 'ANALYTICS_PROFILE_NOT_ACCEPTED',
    });
    expect(await status(s.api, 'PUT', '/settings/modules/analytics', { enabled: false, profile: 'product' })).toEqual({
      status: 400,
      code: 'ANALYTICS_PROFILE_NOT_ACCEPTED',
    });
  });

  it('answers administrators; auditors read only the access log; other roles get 403', async () => {
    const meta = await s.api('GET', '/analytics/api/v1/meta');
    expect(meta).toMatchObject({ profile: 'internal-betrvg', k: 5, access_log: true });
    // the dashboard component: a static script under the app's own CSP (script-src 'self'), never without sign-in
    const script = await s.api('GET', '/analytics/dashboard.js');
    expect(typeof script === 'string' ? script : JSON.stringify(script)).toContain('zaehlwerk-dashboard');
    expect((await fetch(`${s.base}/api/analytics/dashboard.js`)).status).toBe(401);

    const audrey = await as('audrey');
    expect(await status(audrey, 'GET', '/analytics/api/v1/meta')).toMatchObject({ status: 403 });
    expect(await status(audrey, 'GET', '/analytics/api/v1/stats?metrics=events&period=7d')).toMatchObject({ status: 403 });
    expect((await audrey('GET', '/analytics/api/v1/access-log')).entries.length).toBeGreaterThan(0);
    for (const user of ['dana', 'olivia', 'adam', 'vera']) {
      const c = await as(user);
      expect(await status(c, 'GET', '/analytics/api/v1/meta'), user).toMatchObject({ status: 403 });
      expect(await status(c, 'GET', '/analytics/api/v1/access-log'), user).toMatchObject({ status: 403 });
      expect(await status(c, 'GET', '/analytics/dashboard.js'), user).toMatchObject({ status: 403 });
    }
  });

  it("takes the web app's page views from every signed-in person: templates of the route table only", async () => {
    const d = await db();
    const count = () => rows('zw_events');
    const before = await count();
    // every template of the web app is one the collector accepts (none refused as no template)
    // (a page of a module that is off here – the plant registry, data products – is dropped by the server, see below)
    const use = (await s.api('GET', '/auth/status')).me.capabilities.moduleAccess as Record<string, string>;
    const taken = PAGE_ROUTES.filter((r) => pageModulesUsable(r, (id) => use[id] === 'on'));
    expect(taken.length).toBeGreaterThan(80);
    expect(taken.length).toBeLessThan(PAGE_ROUTES.length);
    // the limit is per session and minute (instance.ts): a new session for every 50 views
    for (let i = 0; i < PAGE_ROUTES.length; i += 50) {
      const session = await s.as(ADMIN.username, ADMIN.password);
      for (const route of PAGE_ROUTES.slice(i, i + 50)) await session('POST', '/analytics/collect', { route });
    }
    expect(await count()).toBe(before + taken.length);
    // not an address, an id, a name or anything else: counted as dropped, never stored
    for (const route of ['/runs/run_1234567890abcdef', '/teams/Payments', '/users/jane@acme.example', '/runs?x=1', '/system/unknown', 'runs', '']) {
      expect(await status(s.api, 'POST', '/analytics/collect', { route }), route).toMatchObject({ status: 400 });
    }
    expect(await status(s.api, 'POST', '/analytics/collect', { route: '/runs', extra: 1 })).toMatchObject({ status: 400 });
    expect(await count()).toBe(before + taken.length);
    const stored = d.all<Record<string, unknown>>('SELECT * FROM zw_events ORDER BY ts DESC LIMIT 5');
    expect(JSON.stringify(stored)).not.toMatch(/run_1234567890abcdef|Payments|jane@acme/);
    // text/plain, like a browser's beacon
    const cookie = await loginCookie(s.base, ADMIN.username, ADMIN.password);
    const res = await fetch(`${s.base}/api/analytics/collect`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain;charset=UTF-8', 'x-sm-client': '1', ...authHeaders(cookie) },
      body: JSON.stringify({ route: '/runs/:id' }),
    });
    expect(res.status).toBe(204);
    expect(await count()).toBe(before + taken.length + 1);

    // any signed-in person's own session: every role, not only the people who may read the figures
    for (const user of ['audrey', 'dana', 'olivia', 'adam', 'vera']) {
      expect(await status(await as(user), 'POST', '/analytics/collect', { route: '/runs' }), user).toEqual({ status: 200, code: '' });
    }
    // never without a session, and never with an API token
    expect(
      (
        await fetch(`${s.base}/api/analytics/collect`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sm-client': '1' },
          body: '{"route":"/runs"}',
        })
      ).status,
    ).toBe(401);
    const token = (await s.api('POST', '/me/tokens', { name: 'analytics-test', scope: 'full' })) as { token: string };
    const viaToken = await fetch(`${s.base}/api/analytics/collect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-sm-client': '1', authorization: `Bearer ${token.token}` },
      body: '{"route":"/runs"}',
    });
    expect(viaToken.status).toBe(403);
    // a collect is no query: nothing is written to the audit log
    expect((await auditOf('analytics.query')).every((e) => e.details?.action === 'stats' || e.details?.action === 'access_log')).toBe(true);
    // the server drops a view of a page whose module the caller may not use, and answers as for one that was taken
    const viewsOf = async (route: string) => Number((await db()).get<{ n: number }>('SELECT COUNT(*) AS n FROM zw_events WHERE name = ?', route)!.n);
    const costsBefore = await viewsOf('/costs');
    await s.api('PUT', '/settings/modules/costs/access', { mode: 'selected', grants: [{ subject: 'user:dana' }] });
    try {
      expect(await status(await as('olivia'), 'POST', '/analytics/collect', { route: '/costs' })).toEqual({ status: 200, code: '' });
      expect(await viewsOf('/costs')).toBe(costsBefore);
      expect(await status(await as('dana'), 'POST', '/analytics/collect', { route: '/costs' })).toEqual({ status: 200, code: '' });
      expect(await viewsOf('/costs')).toBe(costsBefore + 1);
    } finally {
      await s.api('PUT', '/settings/modules/costs/access', { mode: 'everyone', grants: [] });
    }
    await s.api('PUT', '/settings/modules/costs', { enabled: false });
    try {
      const detail = await viewsOf('/costs/:scope/:id');
      await s.api('POST', '/analytics/collect', { route: '/costs/:scope/:id' });
      expect(await viewsOf('/costs/:scope/:id')).toBe(detail);
      await s.api('POST', '/analytics/collect', { route: '/runs' });
    } finally {
      await s.api('PUT', '/settings/modules/costs', { enabled: true });
    }
    // a status viewer's status page (the web app sends /status-pages/:id for each one looked at) is counted
    const { createUser } = await import('../src/auth/users.js');
    createUser({ username: 'stan-status', roles: ['status'], password: PW, mustChangePassword: false });
    const statusPage = await viewsOf('/status-pages/:id');
    expect(await status(await as('stan-status'), 'POST', '/analytics/collect', { route: '/status-pages/:id' })).toEqual({ status: 200, code: '' });
    expect(await viewsOf('/status-pages/:id')).toBe(statusPage + 1);
    // the later tests count what they record themselves
    d.run('DELETE FROM zw_events');
  });

  it('limits page views per session, so people behind one address do not share a bucket', async () => {
    // both sessions come from the same address (the test server's). The views are refused as no template (400) so that
    // nothing is recorded; the test relies on Zählwerk counting a refused view against the limit, as 0.2.1 does
    const bad = { route: 'not-a-template' };
    const a = await s.as(ADMIN.username, ADMIN.password);
    const b = await s.as(ADMIN.username, ADMIN.password);
    for (let i = 0; i < 60; i++) expect(await status(a, 'POST', '/analytics/collect', bad)).toMatchObject({ status: 400 });
    expect(await status(a, 'POST', '/analytics/collect', bad)).toMatchObject({ status: 429 });
    // another session at the same address still has its own bucket
    expect(await status(b, 'POST', '/analytics/collect', bad)).toMatchObject({ status: 400 });
  });

  it('audits every query with its shape: names of filters, never their values or the answer', async () => {
    const before = (await auditOf('analytics.query')).length;
    await s.api('GET', '/analytics/api/v1/stats?metrics=events&dimension=name&period=7d&filter.name=secret-event-name');
    await (
      await as('audrey')
    )('GET', '/analytics/api/v1/access-log?outcome=answered');
    const entries = await auditOf('analytics.query');
    expect(entries.length).toBe(before + 2);
    const [log, stats] = entries;
    expect(stats).toMatchObject({
      entityType: 'module',
      entityId: 'analytics',
      details: { action: 'stats', metrics: ['events'], dimensions: ['name'], filters: ['name'], outcome: 'answered' },
    });
    expect(stats.details.period.from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(log.details).toEqual({ action: 'access_log', format: 'json', filters: ['outcome'], outcome: 'answered' });
    expect(JSON.stringify(entries)).not.toContain('secret-event-name');
    expect(JSON.stringify(entries)).not.toContain('rows');
    // a refused question keeps the same shape, with the refusal as its outcome
    expect(await status(s.api, 'GET', '/analytics/api/v1/stats?metrics=events&period=7d&filter.secret-filter=x')).toMatchObject({ status: 400 });
    const [refused] = await auditOf('analytics.query');
    expect(refused.details).toMatchObject({ action: 'stats', metrics: ['events'], dimensions: [] });
    expect(refused.details.outcome).not.toBe('answered');
    expect(JSON.stringify(refused)).not.toContain('secret-filter=x');
  });

  it('switched off: 404, and the job still runs day close and retention under the stored profile', async () => {
    const admin = await s.as('admin', 'Admin-password-1', { autoStepUp: false });
    await admin('DELETE', '/auth/step-up');
    expect(await status(admin, 'PUT', '/settings/modules/analytics', { enabled: false })).toEqual({ status: 403, code: 'STEP_UP_REQUIRED' });
    expect(await view()).toMatchObject({ enabled: true });
    await s.api('PUT', '/settings/modules/analytics', { enabled: false });
    expect((await auditOf('module.disabled')).map((e) => e.entityId)).toContain('module:analytics');
    expect(await status(s.api, 'GET', '/analytics/api/v1/meta')).toEqual({ status: 404, code: 'MODULE_OFF' });
    // no page view is taken while it is off
    const viewsBefore = await rows('zw_events');
    expect(await status(s.api, 'POST', '/analytics/collect', { route: '/runs' })).toEqual({ status: 404, code: 'MODULE_OFF' });
    expect(await rows('zw_events')).toBe(viewsBefore);
    expect(await view()).toMatchObject({ enabled: false, profile: 'internal-betrvg' });
    // what was recorded before: raw events and the salt of a closed day, an aggregate past its retention
    const d = await db();
    const old = Date.now() - 3 * 86_400_000;
    const day = new Date(old).toISOString().slice(0, 10);
    d.run("INSERT INTO zw_events (ts, app, kind, name, props, device) VALUES (?, 'steward', 'event', 'test.recorded', NULL, 'desktop')", old);
    d.run('INSERT INTO zw_salt (day, salt, created_at) VALUES (?, ?, ?)', day, new Uint8Array(32), old);
    d.run("INSERT INTO zw_rollup_day (day, app, events, visitors) VALUES ('2020-01-01', 'steward', 9, 9)");
    const reg = await import('../src/jobs/registry.js');
    const { registerFeatureJobs } = await import('../src/features/index.js');
    registerFeatureJobs();
    expect(reg.listJobs().find((j) => j.name === 'analytics')?.switchedOff).toBeUndefined();
    expect(await reg.runJob('analytics')).toBe(true);
    expect(reg.listJobs().find((j) => j.name === 'analytics')).toMatchObject({ lastResult: 'succeeded' });
    expect(await rows('zw_events')).toBe(0);
    expect(Number(d.get<{ n: number }>('SELECT COUNT(*) AS n FROM zw_salt WHERE day = ?', day)!.n)).toBe(0);
    expect(Number(d.get<{ n: number }>("SELECT COUNT(*) AS n FROM zw_rollup_day WHERE day = '2020-01-01'")!.n)).toBe(0);
    // switched on again: the stored profile, no choice
    await s.api('PUT', '/settings/modules/analytics', { enabled: true });
    expect(await view()).toMatchObject({ enabled: true, profile: 'internal-betrvg' });
  });
});

describe.runIf(ZAEHLWERK)('the operator pin (SM_ANALYTICS_PROFILE)', () => {
  it('a differing pin: not offered, nothing answered, clean-up goes on; removing the pin keeps the stored profile', async () => {
    await setEnv({ SM_ANALYTICS_PROFILE: 'product' });
    expect(await view()).toMatchObject({ enabled: false, notOffered: 'profilePinned', profile: 'internal-betrvg', pinnedProfile: 'product' });
    expect(await status(s.api, 'GET', '/analytics/api/v1/meta')).toEqual({ status: 404, code: 'MODULE_OFF' });
    expect((await s.api('GET', '/auth/status')).me.capabilities.modules.analytics).toBe(false);
    expect(await status(s.api, 'PUT', '/settings/modules/analytics', { enabled: true })).toEqual({ status: 409, code: 'ANALYTICS_NOT_OFFERED' });
    expect(await job()).toMatch(/day close/);
    await setEnv({ SM_ANALYTICS_PROFILE: undefined });
    expect(await view()).toMatchObject({ enabled: true, profile: 'internal-betrvg', pinnedProfile: null });
    expect((await s.api('GET', '/analytics/api/v1/meta')).profile).toBe('internal-betrvg');
  });
});

describe.runIf(ZAEHLWERK)('Delete analytics data', () => {
  it('needs an administrator and a step-up; empties the tables, clears the profile, switches off; audited', async () => {
    expect(await status(await as('dana'), 'DELETE', '/settings/analytics/data')).toMatchObject({ status: 403 });
    const admin = await s.as('admin', 'Admin-password-1', { autoStepUp: false });
    await admin('DELETE', '/auth/step-up');
    expect(await status(admin, 'DELETE', '/settings/analytics/data')).toEqual({ status: 403, code: 'STEP_UP_REQUIRED' });
    expect(await rows('zw_access_log')).toBeGreaterThan(0);

    const out = await deleteData();
    expect(out).toMatchObject({ tables: 6, profile: 'internal-betrvg' });
    for (const t of ['zw_access_log', 'zw_events', 'zw_rollup_day', 'zw_rollup_hour', 'zw_salt']) expect(await rows(t), t).toBe(0);
    // Zählwerk's record of its migrations stays
    expect(await rows('zw_meta')).toBe(Number((await db()).get<{ n: number }>("SELECT COUNT(*) AS n FROM zw_meta WHERE name LIKE 'migration/%'")!.n));
    expect(await view()).toMatchObject({ enabled: false, profile: null });
    const [deleted] = await auditOf('analytics.data_deleted');
    expect(deleted).toMatchObject({ entityType: 'module', entityId: 'analytics', details: { profile: 'internal-betrvg', tables: 6 } });
    expect((await auditOf('module.disabled')).map((e) => e.entityId)).toContain('module:analytics');
    expect(await job()).toMatch(/no profile stored/);
  });

  it('a pin with nothing stored is stored at the switch-on; another profile is refused', async () => {
    await setEnv({ SM_ANALYTICS_PROFILE: 'product' });
    expect(await status(s.api, 'PUT', '/settings/modules/analytics', { enabled: true, profile: 'internal-betrvg' })).toEqual({
      status: 400,
      code: 'ANALYTICS_PROFILE_PINNED',
    });
    await s.api('PUT', '/settings/modules/analytics', { enabled: true });
    expect(await view()).toMatchObject({ enabled: true, profile: 'product', pinnedProfile: 'product' });
    expect((await s.api('GET', '/analytics/api/v1/meta')).profile).toBe('product');
    const [chosen] = await auditOf('analytics.profile_chosen');
    expect(chosen.details).toMatchObject({ profile: 'product', pinned: true });
  });

  it('works while the module is not offered and without the package; then warns no longer', async () => {
    const state = await import('../src/analytics/state.js');
    state.setZaehlwerkLoaderForTest(() => Promise.reject(new Error('Cannot find package zaehlwerk')));
    try {
      await state.loadZaehlwerk();
      expect(await view()).toMatchObject({ enabled: false, notOffered: 'packageMissing', profile: 'product', cleanupBlocked: true });
      expect(await job()).toMatch(/clean-up cannot run/);
      await deleteData();
      expect(await view()).toMatchObject({ profile: null, cleanupBlocked: false });
      expect(await rows('zw_events')).toBe(0);
    } finally {
      state.setZaehlwerkLoaderForTest(null);
      await state.loadZaehlwerk();
    }
    // with nothing stored, deleting again is harmless
    expect(await deleteData()).toMatchObject({ tables: 6, rows: 0, profile: null });
  });
});

describe.runIf(ZAEHLWERK)('two first switch-ons at once', () => {
  it('only one stores its profile; the other is refused', async () => {
    await s.api('PUT', '/settings/modules/analytics', { enabled: false });
    await (await import('../src/analytics/instance.js')).closeAnalytics();
    (await import('../src/settings.js')).writeSetting('analytics.settings', null);
    const before = (await auditOf('analytics.profile_chosen')).length;
    const { switchAnalytics } = await import('../src/analytics/switch.js');
    const { runAs } = await import('../src/auth/context.js');
    const { findUserByName, toAuthUser } = await import('../src/auth/users.js');
    const admin = toAuthUser(findUserByName('admin')!);
    // started together: both before either has stored anything
    const results = await Promise.allSettled((['internal-betrvg', 'product'] as const).map((profile) => runAs(admin, () => switchAnalytics(true, profile))));
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(((results[1] as PromiseRejectedResult).reason as { code?: string }).code).toBe('ANALYTICS_PROFILE_NOT_ACCEPTED');
    expect((await auditOf('analytics.profile_chosen')).length).toBe(before + 1);
    expect(await view()).toMatchObject({ enabled: true, profile: 'internal-betrvg' });
    expect((await s.api('GET', '/analytics/api/v1/meta')).profile).toBe('internal-betrvg');
  });
});

describe.runIf(ZAEHLWERK)('a switch-on during a deletion', () => {
  it('runs after it: the module is never left on without a profile', async () => {
    // a profile stored, the module off
    await s.api('PUT', '/settings/modules/analytics', { enabled: false });
    await (await import('../src/analytics/instance.js')).closeAnalytics();
    (await import('../src/settings.js')).writeSetting('analytics.settings', null);
    await s.api('PUT', '/settings/modules/analytics', { enabled: true, profile: 'internal-betrvg' });
    await s.api('PUT', '/settings/modules/analytics', { enabled: false });
    const { switchAnalytics } = await import('../src/analytics/switch.js');
    const { deleteAnalyticsData } = await import('../src/analytics/delete.js');
    const { runAs } = await import('../src/auth/context.js');
    const { findUserByName, toAuthUser } = await import('../src/auth/users.js');
    const admin = toAuthUser(findUserByName('admin')!);
    // started together: the switch-on still sees the stored profile when it starts
    const [deleted, switched] = await Promise.allSettled([runAs(admin, () => deleteAnalyticsData()), runAs(admin, () => switchAnalytics(true, undefined))]);
    expect(deleted.status).toBe('fulfilled');
    expect(switched.status).toBe('rejected');
    expect(((switched as PromiseRejectedResult).reason as { code?: string }).code).toBe('ANALYTICS_PROFILE_REQUIRED');
    expect(await view()).toMatchObject({ enabled: false, profile: null });
  });
});
