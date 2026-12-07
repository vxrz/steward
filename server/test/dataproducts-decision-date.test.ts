import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setup, startTestServer, type Client, type TestServer } from './helpers.js';

/**
 * The date of a documented decision near midnight (ADR 0038): the date is the recorder's own day, which east of UTC is
 * one day ahead of the server's day (UTC) for a while after their midnight. The server refuses a date only when it is in
 * the future everywhere (UTC+14), and a semantic model approval recorded then is valid today on the server – it never
 * waits for the server's midnight. The server's clock is fixed: 23:30 UTC is 00:30 the next day in Europe/Berlin.
 */

process.env.SM_GATUS_AUTOSTART = '0';
process.env.SM_MONITOR_AUTOSTART = '0';
process.env.SM_MONITOR_DEMO_SIMULATOR = '0';

const PW = 'Demo-password-1';
/** 3 November, 23:30 UTC: already 4 November in Berlin (00:30) */
const LATE = new Date('2026-11-03T23:30:00.000Z');
let s: TestServer;
let dana: Client;
let product = '';
let port = '';
let owner = '';

const fail = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return { status: (e as { status: number }).status, ...((e as { body: Record<string, unknown> }).body ?? {}) };
  }
  throw new Error('expected the call to fail');
};
const decision = (decidedOn: string) => ({ decidedBy: [{ contactId: owner, role: 'productOwner' }], decidedOn });

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: LATE });
  s = await startTestServer();
  await setup(s);
  await s.api('POST', '/demo/setup', {});
  await s.api('PUT', '/settings/modules/dataProducts', { enabled: true });
  dana = await s.as('dana', PW);
  product = (await dana('POST', '/data-products', { key: 'late-orders', name: 'Late orders', owners: ['user:dana'] })).id;
  port = (await dana('POST', `/data-products/${product}/ports`, { direction: 'output', name: 'orders', type: 'table', version: 'v1' })).id;
  owner = (await dana('POST', '/contacts', { name: 'Invented late owner' })).id;
}, 180_000);

afterAll(() => {
  vi.useRealTimers();
});

describe('the date of a documented decision near midnight', () => {
  it('takes the recorder’s today ahead of the server’s day, and refuses a day that has not begun anywhere', async () => {
    const url = `/data-products/${product}/ports/${port}/consumers`;
    // 09:00 UTC: 4 November has begun nowhere yet (23:00 at UTC+14)
    vi.setSystemTime(new Date('2026-11-03T09:00:00.000Z'));
    expect(await fail(dana('POST', url, { kind: 'text', text: 'Invented early BI', decision: decision('2026-11-04') }))).toMatchObject({
      status: 400,
      code: 'DATA_DECISION_INVALID',
      params: { context: 'decidedOn' },
    });
    // 23:30 UTC: 4 November in Berlin – the registration's access is documented, with the date as entered
    vi.setSystemTime(LATE);
    const c = await dana('POST', url, { kind: 'text', text: 'Invented BI', decision: decision('2026-11-04') });
    expect(c).toMatchObject({ approval: 'documented', decision: { decidedOn: '2026-11-04' } });
    // a later day is in the future everywhere
    expect(await fail(dana('POST', url, { kind: 'text', text: 'Invented later BI', decision: decision('2026-11-05') }))).toMatchObject({
      status: 400,
      code: 'DATA_DECISION_INVALID',
      params: { context: 'decidedOn' },
    });
  });

  it('a semantic model approval recorded with the recorder’s today is valid today on the server', async () => {
    const v1 = (await dana('POST', `/data-products/${product}/semantic-model/versions`, { document: 'version: 0.1.1\nsemantic_model: []\n' })).version;
    const view = await dana('POST', `/data-products/${product}/semantic-model/versions/1/sign-off`, { sha256: v1.sha256, decision: decision('2026-11-04') });
    // valid from the day it was recorded on the server; the decision keeps the date as entered
    expect(view.validToday).toMatchObject({ version: 1, signOff: { validFrom: '2026-11-03', decision: { decidedOn: '2026-11-04' } } });
    expect(await dana('GET', `/data-products/${product}/semantic-model/valid?date=2026-11-03`)).toMatchObject({ valid: { version: 1 } });
  });
});
