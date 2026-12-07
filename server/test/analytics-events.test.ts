import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setup, startTestServer, type TestServer } from './helpers.js';

/**
 * What usage analytics records besides page views (ADR 0043, #339, #341): `process.run_started` from the `run.started`
 * event (trigger and via only) with the person who started the run, `process.run_started_automatically` for a start by a
 * schedule, a monitor or a webhook without a person, and the four set-up steps, each once. Every call is a no-op while the module is off. Runs on
 * SQLite and, with SM_TEST_DATABASE_URL, on PostgreSQL. Test runs answer from recordings; nothing leaves the process.
 */

process.env.SM_GATUS_AUTOSTART = '0';
process.env.SM_MONITOR_AUTOSTART = '0';
process.env.SM_MONITOR_DEMO_SIMULATOR = '0';

const ZAEHLWERK = await import('zaehlwerk').then(
  () => true,
  () => false,
);

let s: TestServer;
let platformId = '';

interface Recorded {
  name: string;
  props: Record<string, unknown> | null;
}

/** The raw events Zählwerk stored (internal-betrvg keeps them until day close). */
async function events(): Promise<Recorded[]> {
  const { db } = await import('../src/db.js');
  const { analyticsTables } = await import('../src/analytics/state.js');
  if (!analyticsTables().includes('zw_events')) return [];
  return db()
    .all<{ name: string; props: unknown }>("SELECT name, props FROM zw_events WHERE kind = 'event' ORDER BY ts, name")
    .map((r) => ({ name: r.name, props: typeof r.props === 'string' ? JSON.parse(r.props) : ((r.props as Record<string, unknown> | null) ?? null) }));
}
const named = async (name: string) => (await events()).filter((e) => e.name === name);
/** The distinct visitor hashes Zählwerk stored for an event or a page (null: recorded without a visitor). */
async function visitorsOf(name: string): Promise<(string | null)[]> {
  const { db } = await import('../src/db.js');
  return db()
    .all<{ visitor: string | null }>('SELECT DISTINCT visitor FROM zw_events WHERE name = ?', name)
    .map((r) => r.visitor);
}
// how often each set of props was recorded: events within one timestamp come back in any order (PostgreSQL)
const tally = async (name: string) => {
  const counts: Record<string, number> = {};
  for (const e of await named(name)) counts[JSON.stringify(e.props)] = (counts[JSON.stringify(e.props)] ?? 0) + 1;
  return counts;
};
const settled = () => new Promise((r) => setTimeout(r, 150));

const PROCESS = {
  name: 'Analytics probe',
  connections: [{ slot: 'api' }],
  inputs: [],
  nodes: [
    { id: 'start', type: 'start', x: 0, y: 0 },
    { id: 'get', type: 'http', x: 0, y: 0, connection: 'api', method: 'GET', path: '/health', saveAs: 'h' },
  ],
  wires: [{ from: 'start', port: 'out', to: 'get' }],
};

async function startRun(body: Record<string, unknown>): Promise<string> {
  const { id } = await s.api('POST', '/runs', { bindings: { api: platformId }, ...body });
  await s.waitRun(id, ['succeeded', 'failed', 'cancelled']);
  return id;
}

beforeAll(async () => {
  s = await startTestServer();
  await setup(s);
}, 60_000);
afterAll(async () => {
  (await import('../src/jobs/registry.js')).resetJobs();
  await (await import('../src/analytics/instance.js')).closeAnalytics();
  await s?.app.close();
});

describe('module never switched on', () => {
  it('every call is a no-op: nothing is written, nothing throws', async () => {
    const { trackEvent, trackSetupStep } = await import('../src/analytics/track.js');
    expect(() => trackEvent('process.run_started', { trigger: 'manual' })).not.toThrow();
    expect(() => trackSetupStep('setup.vault_unlocked')).not.toThrow();
    const { readSetting } = await import('../src/settings.js');
    expect(readSetting('analytics.setupSteps', [])).toEqual([]);
    expect(await events()).toEqual([]);
  });
});

describe.runIf(ZAEHLWERK)('module on', () => {
  it('records the set-up steps once: first platform, first process, vault unlocked, first sign-in provider', async () => {
    await s.api('PUT', '/settings/modules/analytics', { enabled: true, profile: 'internal-betrvg' });

    platformId = (
      await s.api('POST', '/platforms', {
        name: 'Probe API',
        kind: 'generic',
        baseUrl: 'http://127.0.0.1:9/api',
        config: { auth: { type: 'none' }, variables: {}, http: { proxy: 'none' } },
      })
    ).id;
    await s.api('POST', `/platforms/${platformId}/recordings`, { status: 200, method: 'GET', path: '/health', body: { ok: true } });
    await s.api('POST', '/platforms', {
      name: 'Second API',
      kind: 'generic',
      baseUrl: 'http://127.0.0.1:9/two',
      config: { auth: { type: 'none' }, variables: {} },
    });
    await s.api('POST', '/processes', { definition: PROCESS });
    await s.api('POST', '/processes', { definition: { ...PROCESS, name: 'Analytics probe two' } });

    await s.api('POST', '/vault/lock');
    await s.api('POST', '/vault/unlock', { passphrase: 'correct horse battery' });
    await s.api('POST', '/vault/lock');
    await s.api('POST', '/vault/unlock', { passphrase: 'correct horse battery' });

    const { DEMO_OIDC } = await import('../src/mock/mockOidc.js');
    const provider = {
      displayName: 'Invented ID',
      type: 'entra',
      issuer: `${s.base}/mock/oidc`,
      clientId: DEMO_OIDC.clientId,
      clientSecret: DEMO_OIDC.clientSecret,
      clientAuth: 'client_secret_post',
      mappings: [{ claimValue: 'SM.Admins', roles: ['admin'], teams: [] }],
      autoProvision: true,
      syncRoles: true,
      enabled: true,
    };
    const first = await s.api('POST', '/sso/providers', provider);
    await s.api('POST', '/sso/providers', { ...provider, displayName: 'Invented ID two' });
    await s.api('PUT', `/sso/providers/${first.id}`, { ...provider, clientSecret: undefined });

    await vi.waitFor(async () =>
      expect((await events()).map((e) => e.name).sort()).toEqual([
        'setup.first_platform',
        'setup.first_process',
        'setup.sso_configured',
        'setup.vault_unlocked',
      ]),
    );
    await settled();
    const names = (await events()).map((e) => e.name).sort();
    // once each: the second platform, the second process, the second unlock and the second provider add nothing
    expect(names).toEqual(['setup.first_platform', 'setup.first_process', 'setup.sso_configured', 'setup.vault_unlocked']);
    expect((await events()).every((e) => e.props === null || Object.keys(e.props).length === 0)).toBe(true);
  });

  it('records a live run start with trigger and via only; debug, test and dry runs are skipped', async () => {
    const before = (await named('process.run_started')).length;
    const processId = (await s.api('GET', '/processes')).find((p: { name: string }) => p.name === 'Analytics probe').id;

    await startRun({ processId, dryRun: true });
    await startRun({ processId, recorded: true });
    await settled();
    expect(await named('process.run_started')).toHaveLength(before);

    // a live run over the web app's session: the platform answers nothing (port 9), so the run fails – it started
    const ui = JSON.stringify({ trigger: 'manual', via: 'ui' });
    const uiBefore = (await tally('process.run_started'))[ui] ?? 0;
    await startRun({ processId });
    await vi.waitFor(async () => expect(await named('process.run_started')).toHaveLength(before + 1));
    expect((await tally('process.run_started'))[ui]).toBe(uiBefore + 1);
  });

  it('a run started with an API token says api; one started through MCP says mcp; no name leaves', async () => {
    const processId = (await s.api('GET', '/processes')).find((p: { name: string }) => p.name === 'Analytics probe').id;
    const before = (await named('process.run_started')).length;
    const tallied = await tally('process.run_started');
    const token = await s.api('POST', '/me/tokens', { name: 'analytics', scope: 'full' });
    const res = await fetch(`${s.base}/api/runs`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ processId, bindings: { api: platformId }, dryRun: false }),
    });
    expect(res.status).toBeLessThan(300);
    await vi.waitFor(async () => expect(await named('process.run_started')).toHaveLength(before + 1));

    const { engine } = await import('../src/engine/index.js');
    const { runAs } = await import('../src/auth/context.js');
    const { findUserByName, toAuthUser } = await import('../src/auth/users.js');
    const admin = toAuthUser(findUserByName('admin')!);
    await runAs(admin, () =>
      engine().start({ processId, inputs: {}, bindings: { api: platformId }, mode: 'live', actor: 'admin', origin: { trigger: 'manual' }, via: 'mcp' }),
    );
    await vi.waitFor(async () => expect(await named('process.run_started')).toHaveLength(before + 2));

    const after = await tally('process.run_started');
    const api = JSON.stringify({ trigger: 'manual', via: 'api' });
    const mcp = JSON.stringify({ trigger: 'manual', via: 'mcp' });
    expect(after[api]).toBe((tallied[api] ?? 0) + 1);
    expect(after[mcp]).toBe((tallied[mcp] ?? 0) + 1);
    const everything = JSON.stringify(await events());
    for (const secret of ['Analytics probe', 'Probe API', 'admin', platformId, processId]) expect(everything).not.toContain(secret);
  });

  it('a start by a schedule, a monitor or a webhook is an automatic start, recorded without a visitor', async () => {
    const processId = (await s.api('GET', '/processes')).find((p: { name: string }) => p.name === 'Analytics probe').id;
    const before = await tally('process.run_started_automatically');
    const manualBefore = (await named('process.run_started')).length;
    const { engine } = await import('../src/engine/index.js');
    for (const trigger of ['schedule', 'monitor', 'webhook'] as const)
      await engine().start({ processId, inputs: {}, bindings: { api: platformId }, mode: 'live', actor: 'admin', origin: { trigger } });
    await vi.waitFor(async () => expect((await named('process.run_started_automatically')).length).toBe(Object.values(before).reduce((a, b) => a + b, 0) + 3));
    const after = await tally('process.run_started_automatically');
    for (const trigger of ['schedule', 'monitor', 'webhook']) {
      const key = JSON.stringify({ trigger });
      expect(after[key], trigger).toBe((before[key] ?? 0) + 1);
    }
    await settled();
    expect(await named('process.run_started')).toHaveLength(manualBefore);
    // no person behind it: Zählwerk stores no visitor, so it counts exactly (eventsWithoutPerson)
    expect(await visitorsOf('process.run_started_automatically')).toEqual([null]);
  });

  it("Run now on a schedule is the person's start, not the schedule's", async () => {
    const processId = (await s.api('GET', '/processes')).find((p: { name: string }) => p.name === 'Analytics probe').id;
    const sch = await s.api('POST', '/schedules', {
      name: 'Analytics hourly',
      processId,
      cron: '0 * * * *',
      inputs: {},
      bindings: { api: platformId },
      enabled: false,
    });
    const automatic = (await named('process.run_started_automatically')).length;
    const key = JSON.stringify({ trigger: 'schedule', via: 'ui' });
    const before = (await tally('process.run_started'))[key] ?? 0;
    const { id } = await s.api('POST', `/schedules/${sch.id}/run`);
    await s.waitRun(id, ['succeeded', 'failed', 'cancelled']);
    await vi.waitFor(async () => expect((await tally('process.run_started'))[key] ?? 0).toBe(before + 1));
    expect(await named('process.run_started_automatically')).toHaveLength(automatic);
    const { db } = await import('../src/db.js');
    expect(
      db().get<{ visitor: string | null }>("SELECT visitor FROM zw_events WHERE name = 'process.run_started' ORDER BY id DESC LIMIT 1")!.visitor,
    ).not.toBeNull();
  });

  it("a webhook's test call from the web app is a person's start, not the webhook's", async () => {
    const processId = (await s.api('GET', '/processes')).find((p: { name: string }) => p.name === 'Analytics probe').id;
    const hook = await s.api('POST', '/triggers', {
      name: 'Analytics hook',
      processId,
      enabled: true,
      dryRun: false,
      inputMapping: {},
      bindings: { api: platformId },
      authMode: 'token',
      allowedCidrs: [],
      allowedHeaders: [],
      rateLimitPerMinute: 60,
      dedupeSeconds: 0,
      skipIfRunning: false,
    });
    const automatic = (await named('process.run_started_automatically')).length;
    const key = JSON.stringify({ trigger: 'webhook', via: 'ui' });
    const before = (await tally('process.run_started'))[key] ?? 0;
    await s.api('POST', `/triggers/${hook.trigger.id}/test`, { payload: {}, dryRun: false });
    await vi.waitFor(async () => expect((await tally('process.run_started'))[key] ?? 0).toBe(before + 1));
    await settled();
    expect(await named('process.run_started_automatically')).toHaveLength(automatic);
  });

  it("a sub-process is not a start of its own, and a run's actor that is no user counts nobody", async () => {
    const { emit } = await import('../src/events.js');
    const { runAs } = await import('../src/auth/context.js');
    const { findUserByName, toAuthUser } = await import('../src/auth/users.js');
    const base = { processId: 'proc_x', processName: 'Analytics probe', dryRun: false, mode: 'live' as const, debug: null };
    const before = { manual: (await named('process.run_started')).length, automatic: (await named('process.run_started_automatically')).length };
    // a child of a scheduled run carries the schedule owner's name as its actor
    emit('run.started', { ...base, runId: 'run_child', actor: 'admin', trigger: 'subprocess' });
    // inside the admin's request, a start by an actor that is no user must not borrow the request's user
    await runAs(toAuthUser(findUserByName('admin')!), async () =>
      emit('run.started', { ...base, runId: 'run_nobody', actor: 'nobody-here', trigger: 'manual' }),
    );
    await vi.waitFor(async () => expect(await named('process.run_started')).toHaveLength(before.manual + 1));
    await settled();
    expect(await named('process.run_started_automatically')).toHaveLength(before.automatic);
    const { db } = await import('../src/db.js');
    const last = db().get<{ visitor: string | null }>("SELECT visitor FROM zw_events WHERE name = 'process.run_started' ORDER BY id DESC LIMIT 1")!;
    expect(last.visitor).toBeNull();
  });

  it('a manual start counts the person who started it: the same visitor as their page views, never their id', async () => {
    const processId = (await s.api('GET', '/processes')).find((p: { name: string }) => p.name === 'Analytics probe').id;
    await s.api('POST', '/analytics/collect', { route: '/runs' });
    const { engine } = await import('../src/engine/index.js');
    const { runAs } = await import('../src/auth/context.js');
    const { findUserByName, toAuthUser } = await import('../src/auth/users.js');
    const admin = findUserByName('admin')!;
    const before = (await named('process.run_started')).length;
    // a run carries its actor: the visitor is theirs, whoever's request the start happens to run in
    await runAs(toAuthUser(admin), () =>
      engine().start({ processId, inputs: {}, bindings: { api: platformId }, mode: 'live', actor: 'admin', origin: { trigger: 'manual' }, via: 'mcp' }),
    );
    await vi.waitFor(async () => expect(await named('process.run_started')).toHaveLength(before + 1));
    const { db } = await import('../src/db.js');
    const start = db().get<{ visitor: string | null }>("SELECT visitor FROM zw_events WHERE name = 'process.run_started' ORDER BY id DESC LIMIT 1")!.visitor;
    expect(start).not.toBeNull();
    expect(await visitorsOf('/runs')).toEqual([start]);
    expect(JSON.stringify(db().all('SELECT * FROM zw_events'))).not.toContain(admin.id);
  });

  it('via stays out of the record, the audit entry and the protocol hash', async () => {
    const { engine } = await import('../src/engine/index.js');
    const { runAs } = await import('../src/auth/context.js');
    const { findUserByName, toAuthUser } = await import('../src/auth/users.js');
    const admin = toAuthUser(findUserByName('admin')!);
    const processId = (await s.api('GET', '/processes')).find((p: { name: string }) => p.name === 'Analytics probe').id;
    const start = (via?: 'ui' | 'api' | 'mcp') =>
      runAs(admin, async () => {
        const { runId } = await engine().start({
          processId,
          inputs: {},
          bindings: { api: platformId },
          mode: 'test',
          actor: 'admin',
          origin: { trigger: 'manual' },
          ...(via ? { via } : {}),
        });
        await s.waitRun(runId, ['succeeded', 'failed', 'cancelled']);
        return runId;
      });
    const a = await start();
    const b = await start('mcp');
    const [ra, rb] = await Promise.all([s.api('GET', `/runs/${a}/report.json`), s.api('GET', `/runs/${b}/report.json`)]);
    expect(rb.protocolHash).toBe(ra.protocolHash);
    expect(JSON.stringify(await s.api('GET', `/runs/${b}`))).not.toMatch(/"via"|mcp/);
    const entries = (await s.api('GET', `/audit?action=run.started&limit=50`)) as { runId?: string; details: unknown }[];
    expect(JSON.stringify(entries.filter((e) => e.runId === b))).not.toMatch(/"via"/);
  });

  it('a run that waits for a slot is recorded with its via once it starts', async () => {
    const { config } = await import('../src/config.js');
    const { engine } = await import('../src/engine/index.js');
    const { runAs } = await import('../src/auth/context.js');
    const { findUserByName, toAuthUser } = await import('../src/auth/users.js');
    const admin = toAuthUser(findUserByName('admin')!);
    const waits = (
      await s.api('POST', '/processes', {
        definition: {
          name: 'Analytics waits',
          connections: [],
          inputs: [],
          nodes: [
            { id: 'start', type: 'start', x: 0, y: 0 },
            { id: 'w', type: 'wait', x: 0, y: 0, seconds: 30 },
          ],
          wires: [{ from: 'start', port: 'out', to: 'w' }],
        },
      })
    ).id;
    const mcp = JSON.stringify({ trigger: 'manual', via: 'mcp' });
    const before = await tally('process.run_started');
    const limit = config.maxConcurrentRuns;
    config.maxConcurrentRuns = 1;
    try {
      const a = await s.api('POST', '/runs', { processId: waits });
      const b = await runAs(admin, () =>
        engine().start({ processId: waits, inputs: {}, bindings: {}, mode: 'live', actor: 'admin', origin: { trigger: 'manual' }, via: 'mcp' }),
      );
      expect(b.status).toBe('queued');
      await settled();
      // queued: not started yet, not recorded
      expect((await tally('process.run_started'))[mcp] ?? 0).toBe(before[mcp] ?? 0);
      await s.api('POST', `/runs/${a.id}/cancel`, {});
      await vi.waitFor(async () => expect((await tally('process.run_started'))[mcp] ?? 0).toBe((before[mcp] ?? 0) + 1));
      await s.api('POST', `/runs/${b.runId}/cancel`, {});
      await s.waitRun(b.runId, ['cancelled']);
    } finally {
      config.maxConcurrentRuns = limit;
    }
  });

  it('a run that resumes is not counted as a second start', async () => {
    const { db } = await import('../src/db.js');
    const processId = (await s.api('GET', '/processes')).find((p: { name: string }) => p.name === 'Analytics probe').id;
    const id = await startRun({ processId });
    await vi.waitFor(async () => expect(Object.keys(await tally('process.run_started')).length).toBeGreaterThan(0));
    await settled();
    const before = await tally('process.run_started');
    // as after a restart: the run resumes from its journal
    db().run("UPDATE runs SET status = 'interrupted', finished_at = NULL, error = NULL WHERE id = ?", id);
    await s.api('POST', `/runs/${id}/resume`);
    await s.waitRun(id, ['succeeded', 'failed', 'cancelled']);
    await settled();
    expect(await tally('process.run_started')).toEqual(before);
  });

  it('is a no-op again once the module is switched off', async () => {
    await s.api('PUT', '/settings/modules/analytics', { enabled: false });
    const processId = (await s.api('GET', '/processes')).find((p: { name: string }) => p.name === 'Analytics probe').id;
    const before = await events();
    await startRun({ processId });
    const { trackSetupStep } = await import('../src/analytics/track.js');
    trackSetupStep('setup.sso_configured');
    await s.api('POST', '/platforms', {
      name: 'Third API',
      kind: 'generic',
      baseUrl: 'http://127.0.0.1:9/three',
      config: { auth: { type: 'none' }, variables: {} },
    });
    await settled();
    expect(await events()).toEqual(before);
  });

  it('Delete analytics data forgets the set-up steps sent, so they are recorded again', async () => {
    const { readSetting } = await import('../src/settings.js');
    expect(readSetting<string[]>('analytics.setupSteps', [])).toHaveLength(4);
    const { deleteAnalyticsData } = await import('../src/analytics/delete.js');
    const { runAs } = await import('../src/auth/context.js');
    const { findUserByName, toAuthUser } = await import('../src/auth/users.js');
    await runAs(toAuthUser(findUserByName('admin')!), () => deleteAnalyticsData());
    expect(readSetting<string[]>('analytics.setupSteps', [])).toEqual([]);
    expect(await named('setup.sso_configured')).toEqual([]);

    await s.api('PUT', '/settings/modules/analytics', { enabled: true, profile: 'internal-betrvg' });
    const { trackSetupStep } = await import('../src/analytics/track.js');
    trackSetupStep('setup.sso_configured');
    await vi.waitFor(async () => expect(await named('setup.sso_configured')).toHaveLength(1));
    expect(readSetting<string[]>('analytics.setupSteps', [])).toEqual(['setup.sso_configured']);
  });
});
