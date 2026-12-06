import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setup, startTestServer, type TestServer } from './helpers.js';

/**
 * What usage analytics records besides page views (ADR 0043, #339): `process.run_started` from the `run.started` event
 * (trigger and via only) and the four set-up steps, each once. Every call is a no-op while the module is off. Runs on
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
    await startRun({ processId });
    await vi.waitFor(async () => expect(await named('process.run_started')).toHaveLength(before + 1));
    const [rec] = (await named('process.run_started')).slice(-1);
    expect(rec!.props).toEqual({ trigger: 'manual', via: 'ui' });
  });

  it('a run started with an API token says api; one started through MCP says mcp; no name leaves', async () => {
    const processId = (await s.api('GET', '/processes')).find((p: { name: string }) => p.name === 'Analytics probe').id;
    const before = (await named('process.run_started')).length;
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

    const recs = (await named('process.run_started')).slice(before).map((e) => e.props);
    expect(recs).toEqual([
      { trigger: 'manual', via: 'api' },
      { trigger: 'manual', via: 'mcp' },
    ]);
    const everything = JSON.stringify(await events());
    for (const secret of ['Analytics probe', 'Probe API', 'admin', platformId, processId]) expect(everything).not.toContain(secret);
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
});
