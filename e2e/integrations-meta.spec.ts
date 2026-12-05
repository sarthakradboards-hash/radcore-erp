// Meta lead ads (RAD-200, ADR-013 §6, §7) over the production path, against the fake Graph server the worker uses when
// RADCORE_FAKE_OUTSIDE=1: a signed leadgen notice becomes a lead; Check connection shows the token working, then ending
// soon; Catch up adds a form's missed lead once. The page token is a test value stored the way the owner's script stores it.
// Chromium only: it writes shared rows.
import { randomUUID } from 'node:crypto';
import { expect, expectAccessible, test } from './fixtures.ts';
import { asSuperuser, postSigned, storeTestSecret } from './outside.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

// The fake Graph makes a lead's phone from its id.
const phoneOf = (id: string) => `+9198${id.slice(-8)}`;

test('a Meta lead is fetched, the connection is checked, and a catch-up adds a missed lead once', async ({ page }) => {
  const appSecret = `e2e-${randomUUID()}`;
  await storeTestSecret('crm.meta_app_secret', appSecret);
  // The fake reads "-<n>d" at the end of the token as the days it has left.
  const token = (days: number) => `e2e-${randomUUID().slice(0, 8)}-${String(days)}d`;
  await storeTestSecret('crm.meta_page_token', token(90));
  await asSuperuser((db) => db.query("delete from radcore.integration_checks where source = 'POST /hooks/meta-leads'"));
  const leads = (ids: string[]) => asSuperuser(async (db) => Number((await db.query<{ n: string }>(
    'select count(*) as n from radcore.leads where phone = any($1)', [ids.map(phoneOf)])).rows[0]?.n));

  // A notice for a lead of this form, signed as Meta signs it: the worker fetches the lead and makes it an enquiry.
  const form = String(Date.now()).slice(-8);
  const [kept, missed] = [`${form}1`, `${form}2`];
  const notice = JSON.stringify({ object: 'page', entry: [{ id: '1', changes: [{ field: 'leadgen', value: { leadgen_id: kept, form_id: form, page_id: '1' } }] }] });
  expect((await postSigned('/hooks/meta-leads', notice, appSecret)).status).toBe(200);
  await expect.poll(() => leads([kept]), { timeout: 60_000 }).toBe(1);

  await page.goto('/admin/integrations');
  await expect(page.getByRole('heading', { level: 1, name: 'Integrations' })).toBeVisible();
  const meta = page.getByRole('table', { name: 'Integrations' }).getByRole('row').filter({ hasText: 'Meta' });
  await expect(meta).toContainText('Not checked');

  // Check connection: working, with the token's end; then a token near its end is warned of.
  await page.getByRole('button', { name: 'Check connection' }).click();
  await expect(meta).toContainText('Working, token ends', { timeout: 30_000 });
  await storeTestSecret('crm.meta_page_token', token(5));
  await page.getByRole('button', { name: 'Check connection' }).click();
  await expect(meta).toContainText('Set a new one soon', { timeout: 30_000 });
  await expectAccessible(page);

  // Catch up: the form's other lead is added, and a second run adds nothing.
  await page.getByLabel('Meta form number').fill(form);
  await page.getByRole('button', { name: 'Catch up' }).click();
  await expect.poll(() => leads([missed]), { timeout: 60_000 }).toBe(1);
  await page.getByRole('button', { name: 'Catch up' }).click();
  await expect.poll(() => asSuperuser(async (db) => Number((await db.query<{ n: string }>(
    "select count(*) as n from pgboss.job where name = 'crm.meta-catch-up' and state = 'completed' and data::text like $1", [`%${form}%`])).rows[0]?.n)),
  { timeout: 60_000 }).toBe(2);
  expect(await leads([kept, missed])).toBe(2);
});

test.describe('a refused check', () => {
  test.use({ expectedStatuses: [403] });
  test('says so beside its button', async ({ page }) => {
    await page.route('**/api/integrations/meta/check', (route) => route.fulfill({ status: 403, contentType: 'application/json',
      body: JSON.stringify({ code: 'forbidden', message: 'You may not check the connection.', issues: [], requestId: 'e2e' }) }));
    await page.goto('/admin/integrations');
    // Clicking before React hydrates the button is lost.
    await page.waitForFunction(() => Object.keys(document.querySelector('main button') ?? {}).some((k) => k.startsWith('__reactFiber')));
    await page.getByRole('button', { name: 'Check connection' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'You may not check the connection.' })).toBeVisible();
  });
});
