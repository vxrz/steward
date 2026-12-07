import type { APIRequestContext } from '@playwright/test';
import { test, expect } from './support/fixtures';
import { authFile } from './support/env';
import { json } from './support/helpers';

/**
 * The date of a documented decision east of UTC (ADR 0038): the forms default the date to the browser's today, which
 * east of UTC is one day ahead of the server's day (UTC) for a while after local midnight. The browser runs at UTC+14
 * (Pacific/Kiritimati), where today is the latest day anywhere – ahead of the server's day from 10:00 to 24:00 UTC: the
 * documented access is saved and the approval of a semantic model version is valid today. Seeded through the API. The
 * server's clock cannot be fixed here: server/test/dataproducts-decision-date.test.ts pins it (23:30 UTC).
 */

interface Seed {
  token: string;
  product: string;
}

let seeded: Promise<Seed> | null = null;

async function post<T = { id: string }>(api: APIRequestContext, url: string, data: unknown): Promise<T> {
  return json<T>(await api.post(url, { data }));
}

async function seed(admin: APIRequestContext): Promise<Seed> {
  expect((await admin.put('/api/settings/modules/dataProducts', { data: { enabled: true } })).ok()).toBe(true);
  const token = `DDT${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
  const key = token.toLowerCase();
  const product = (await post(admin, '/api/data-products', { key: `${key}-orders`, name: `Dated orders ${token}`, owners: ['user:dana'] })).id;
  const port = (await post(admin, `/api/data-products/${product}/ports`, { direction: 'output', name: 'orders', type: 'table', version: 'v1' })).id;
  await post(admin, `/api/data-products/${product}/ports/${port}/consumers`, { kind: 'text', text: `Invented BI ${token}`, approval: 'notDocumented' });
  return { token, product };
}

test.describe('documented decisions east of UTC', () => {
  test.use({ storageState: authFile('dana'), timezoneId: 'Pacific/Kiritimati' });
  let s: Seed;
  test.beforeEach(async ({ apiAs }) => {
    seeded ??= (async () => seed(await apiAs('admin')))();
    s = await seeded;
  });

  test('access documented and a semantic model approved with the browser’s today', async ({ page, apiAs }) => {
    test.setTimeout(120_000);
    const dana = await apiAs('dana');
    await post(dana, '/api/contacts', { name: `Invented product owner ${s.token}` });

    // the access of a registration, decided today (the form's default)
    await page.goto(`/data-products/${s.product}/ports`);
    await page.getByTestId('port-orders').getByTestId('port-consumers-toggle').click();
    await page.getByRole('button', { name: `Change the consumer Invented BI ${s.token}` }).click();
    await page.getByTestId('consumer-documented').check();
    await page.getByTestId('consumer-decision-by-search').fill(`Invented product owner ${s.token}`);
    await page.getByRole('option', { name: `Invented product owner ${s.token}` }).click();
    await page.getByTestId('consumer-save').click();
    await expect(page.getByTestId('consumer-approval-documented')).toBeVisible();

    // the approval of a semantic model version, given today: valid today
    await post(dana, `/api/data-products/${s.product}/semantic-model/versions`, { document: 'version: 0.1.1\nsemantic_model: []\n' });
    await page.goto(`/data-products/${s.product}/semantic-model`);
    await page.getByTestId('semantic-version-1').getByRole('button', { name: 'Record approval of version 1' }).click();
    await page.getByTestId('semantic-signoff-decision-by-search').fill(`Invented product owner ${s.token}`);
    await page.getByRole('option', { name: `Invented product owner ${s.token}` }).click();
    await page.getByTestId('semantic-signoff-save').click();
    await expect(page.getByTestId('semantic-valid-today')).toContainText(`Valid today: version 1, approved by Invented product owner ${s.token}`);
  });
});
