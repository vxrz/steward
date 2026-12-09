import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { caActionUpdate, changeOf, dataElementUpdate } from '@sm/shared';
import { setup, startTestServer, type TestServer } from './helpers.js';

/**
 * A change names the keys it changes, and the others stay as they are. Zod 4 fills in a key's `.default()` also under
 * `.partial()`, so a change to a machine blueprint's reference set its signal list to empty and removed it – with the
 * mappings of its signals – and a change to one signal reset its meaning and importance. `changeOf` (shared) leaves a key
 * that is left out.
 */

process.env.SM_GATUS_AUTOSTART = '0';
process.env.SM_MONITOR_AUTOSTART = '0';
process.env.SM_MONITOR_DEMO_SIMULATOR = '0';

let s: TestServer;

beforeAll(async () => {
  s = await startTestServer();
  await setup(s);
  await s.api('PUT', '/settings/plant', { enabled: true, enterprise: 'Invented Plant AG', labels: {}, fields: {} });
});
afterAll(async () => {
  await s?.app.close();
});

describe('change schemas fill in nothing that is left out', () => {
  it('every change schema reads an empty change as empty', async () => {
    const bp = await import('../src/plant/blueprints.js');
    const reviews = await import('../src/records/reviews.js');
    const schemas = {
      blueprintUpdate: bp.blueprintUpdate,
      signalUpdate: bp.signalUpdate,
      caActionUpdate,
      dataElementUpdate,
      measureChange: reviews.measureChange,
    };
    for (const [name, schema] of Object.entries(schemas)) expect([name, schema.parse({})]).toEqual([name, {}]);
  });

  it('a key that is named still gets its rules (trimmed, duplicates removed)', async () => {
    const bp = await import('../src/plant/blueprints.js');
    expect(bp.signalUpdate.parse({ name: '  Energy  ', aliases: ['E', 'E'] })).toEqual({ name: 'Energy', aliases: ['E'] });
  });

  it('leaves out a default under a nullable or a prefault too, stays strict, and refuses a check it would lose', () => {
    const change = changeOf(z.object({ n: z.string().default('x').nullable(), p: z.array(z.string()).prefault([]) }).strict());
    expect(change.parse({})).toEqual({});
    expect(change.parse({ n: null })).toEqual({ n: null });
    expect(() => change.parse({ other: 1 })).toThrow();
    expect(() =>
      changeOf(
        z.object({
          r: z
            .string()
            .default('a')
            .refine((v) => v !== 'b'),
        }),
      ),
    ).toThrow(/check after .default/);
  });
});

describe('a machine blueprint', () => {
  const signals = [
    { id: 'energy', name: 'Energy total', meaning: 'Energy used since the start', why: ['energy'], importance: 'must', aliases: ['kWh'] },
    { id: 'state', name: 'Machine state', meaning: 'Running, idle or stopped' },
  ];

  it('keeps its signals, description and version when only its reference changes', async () => {
    await s.api('POST', '/plant/blueprints', {
      id: 'press',
      name: 'Press',
      description: 'Hydraulic press line',
      reference: 'REF-1',
      version: '1.0',
      signals,
    });
    const before = await s.api('GET', '/plant/blueprints/press');
    const after = await s.api('PUT', '/plant/blueprints/press', { reference: 'REF-2' });
    expect(after.reference).toBe('REF-2');
    expect(after.signals).toEqual(before.signals);
    expect(after.signals).toHaveLength(2);
    expect([after.description, after.version]).toEqual(['Hydraulic press line', '1.0']);
    // the audit entry names the reference as the only change
    const entry = (await s.api('GET', '/audit?entityType=blueprint&entityId=press')).find((a: { action: string }) => a.action === 'blueprint.updated');
    expect(entry.details.changes).toEqual(['reference']);
    expect(entry.details.signals.removed).toEqual([]);
  });

  it('keeps the other fields of a signal when one of them changes', async () => {
    const after = await s.api('PUT', '/plant/blueprints/press/signals/energy', { name: 'Energy counter' });
    expect(after.signals.find((x: { id: string }) => x.id === 'energy')).toMatchObject({
      name: 'Energy counter',
      meaning: 'Energy used since the start',
      why: ['energy'],
      importance: 'must',
      aliases: ['kWh'],
    });
  });

  it('still takes the whole signal list when it is given, and an empty one empties it', async () => {
    expect((await s.api('PUT', '/plant/blueprints/press', { signals: [signals[1]] })).signals.map((x: { id: string }) => x.id)).toEqual(['state']);
    expect((await s.api('PUT', '/plant/blueprints/press', { signals: [] })).signals).toEqual([]);
  });
});
