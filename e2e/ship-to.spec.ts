// RAD-254: a party's shipping address is saved on its page, fills the order's "Ship to" boxes, and is the order's own from then on.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { writeFileSync } from 'node:fs';
import { apiSignIn, seedPerson, seedRole, stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

const u = randomUUID().slice(0, 6).toUpperCase();
const NAME = `Ship customer ${u}`;
const ITEM = `Ship helmet ${u}`;
const OTHER = `Ship other ${u}`;
// May edit orders and parties, never see an address (no parties:contact).
const BLIND = `ship_blind_${u.toLowerCase().replace(/[0-9]/g, 'x')}`;
let partyId = '';
let otherId = '';

test.beforeAll(async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  try {
    const post = async (path: string, data: unknown) => {
      const res = await admin.request.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: baseURL! } });
      expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
      return (await res.json()) as { id: string };
    };
    partyId = (await post('/parties', { name: NAME, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null,
      email: null, addressLine1: '12 MG Road', addressLine2: null, city: 'Pune', pincode: '411001' })).id;
    otherId = (await post('/parties', { name: OTHER, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null,
      addressLine1: null, addressLine2: null, city: null, pincode: null, shipAddressLine1: '9 Ring Road', shipCity: 'Delhi', shipPincode: '110001',
      shipStateCode: '07' })).id;
    const { id: categoryId } = await post('/item-categories', { name: `Ship goods ${u}` });
    await post('/items', { sku: `SH-${u}`, name: ITEM, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false,
      purchasePrice: '100' });
  } finally {
    await admin.close();
  }
});

const fact = (page: Page, term: string) => page.locator('dt', { hasText: new RegExp(`^${term}$`) }).locator('xpath=following-sibling::dd[1]');
const box = (page: Page) => page.getByRole('group', { name: 'Ship to' });
async function narrow(page: Page) {
  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expectAccessible(page);
  await page.setViewportSize(wide);
}

test('saved on the party, filled on the order, kept on the order, changed and cleared there', async ({ page }) => {
  await page.goto(`/admin/parties/${partyId}`);
  await expect(fact(page, 'Shipping address')).toHaveText('Same as billing');
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Change the party' });
  await form.getByLabel('Shipping address', { exact: true }).fill('7 Depot Road');
  await form.getByLabel('Shipping city').fill('Bengaluru');
  await form.getByLabel('Shipping PIN code').fill('560001');
  await form.getByLabel('Shipping state').selectOption('29');
  await form.getByRole('button', { name: 'Save party' }).click();
  await expect(fact(page, 'Shipping address')).toHaveText('7 Depot Road, Bengaluru, 560001, Karnataka (29)');
  await narrow(page);

  await page.goto('/sales/orders/new');
  await page.getByRole('combobox', { name: 'Customer' }).fill(NAME);
  await page.getByRole('option', { name: NAME }).first().click();
  await expect(box(page).getByLabel('Delivery address')).toHaveValue('7 Depot Road, Bengaluru 560001');
  await expect(box(page).getByLabel('Delivery state')).toHaveValue('29');
  const line = page.getByRole('group', { name: /^Line 1\b/ });
  await line.getByRole('combobox', { name: 'Item' }).fill(ITEM);
  await page.getByRole('option', { name: ITEM }).first().click();
  await line.getByLabel('Rate').fill('100');
  await narrow(page);
  await page.getByRole('button', { name: 'Save the order' }).click();
  await expect(page).toHaveURL(/\/sales\/orders\/[0-9a-f-]{36}$/);
  await expect(fact(page, 'Ship to')).toHaveText(`${NAME}, 7 Depot Road, Bengaluru 560001, Karnataka`);
  const order = page.url();

  await page.goto(`${order}/edit`);
  await expect(box(page).getByLabel('Deliver to')).toHaveValue(NAME);
  await box(page).getByLabel('Deliver to').fill('Site office');
  await page.getByRole('button', { name: 'Save the order' }).click();
  await expect(fact(page, 'Ship to')).toHaveText('Site office, 7 Depot Road, Bengaluru 560001, Karnataka');

  await page.goto(`${order}/edit`);
  await expect(box(page).getByLabel('Deliver to')).toHaveValue('Site office');
  await box(page).getByLabel('Deliver to').fill('');
  await box(page).getByLabel('Delivery address').fill('');
  await box(page).getByLabel('Delivery state').selectOption('');
  await page.getByRole('button', { name: 'Save the order' }).click();
  await expect(page).toHaveURL(order);
  await expect(fact(page, 'Ship to')).toHaveCount(0);
});

async function pick(page: Page, name: string) {
  await page.getByRole('combobox', { name: 'Customer' }).fill(name);
  await page.getByRole('option', { name }).first().click();
}

test('keeps an address typed on a new order, while the customer loads and when the customer changes', async ({ page }) => {
  // The customer's details are slow to arrive: what is typed meanwhile stays.
  let release = () => {};
  const held = new Promise<void>((done) => { release = done; });
  await page.route((url) => url.pathname === `/api/parties/${partyId}`, async (route) => { await held; await route.continue(); });
  await page.goto('/sales/orders/new');
  await pick(page, NAME);
  await box(page).getByLabel('Deliver to').fill('Site office');
  await box(page).getByLabel('Delivery address').fill('3 Station Road, Pune 411001');
  const loaded = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/parties/${partyId}`);
  release();
  await loaded;
  await expect(box(page).getByLabel('Delivery address')).toHaveValue('3 Station Road, Pune 411001');
  await pick(page, OTHER);
  await expect(box(page).getByLabel('Delivery address')).toHaveValue('3 Station Road, Pune 411001');
  await expect(box(page).getByLabel('Deliver to')).toHaveValue('Site office');
});

test.describe('without parties:contact', () => {
  test.beforeAll(async ({ baseURL }) => {
    await seedRole(BLIND, `E2E ship blind ${u}`, ['session:read', 'items:read', 'stock:read', 'prices:read', 'parties:read', 'parties:write',
      'company:read', 'sales:read', 'sales:write']);
    writeFileSync(stateFor(BLIND), JSON.stringify({ cookies: [], origins: [] }));
    const person = await apiSignIn(baseURL!, (await seedPerson(BLIND)).email);
    await person.storageState({ path: stateFor(BLIND) });
    await person.dispose();
  });

  test('saving an order and a party leaves the address they cannot see', async ({ page, browser, baseURL }) => {
    const blind = await browser.newContext({ storageState: stateFor(BLIND), baseURL: baseURL! });
    try {
      await page.goto('/sales/orders/new');
      await pick(page, OTHER);
      await expect(box(page).getByLabel('Delivery state')).toHaveValue('07');
      const line = page.getByRole('group', { name: /^Line 1\b/ });
      await line.getByRole('combobox', { name: 'Item' }).fill(ITEM);
      await page.getByRole('option', { name: ITEM }).first().click();
      await line.getByLabel('Rate').fill('100');
      await page.getByRole('button', { name: 'Save the order' }).click();
      await expect(page).toHaveURL(/\/sales\/orders\/[0-9a-f-]{36}$/);
      const order = page.url();
      const theirs = await blind.newPage();
      await theirs.goto(`${order}/edit`);
      await theirs.getByLabel('Notes').fill('Ring before delivery');
      await theirs.getByRole('button', { name: 'Save the order' }).click();
      await expect(theirs).toHaveURL(order);
      await page.reload();
      await expect(fact(page, 'Ship to')).toHaveText(`${OTHER}, 9 Ring Road, Delhi 110001, Delhi`);
      await theirs.goto(`/admin/parties/${otherId}`);
      await theirs.getByRole('button', { name: 'Edit', exact: true }).click();
      const form = theirs.getByRole('dialog', { name: 'Change the party' });
      await expect(form.getByRole('combobox', { name: 'Shipping state' })).toHaveCount(0);
      await form.getByLabel('Name', { exact: true }).fill(`${OTHER} renamed`);
      await form.getByRole('button', { name: 'Save party' }).click();
      await expect(theirs.getByRole('heading', { level: 1 })).toHaveText(`${OTHER} renamed`);
      await page.goto(`/admin/parties/${otherId}`);
      await expect(fact(page, 'Shipping address')).toHaveText('9 Ring Road, Delhi, 110001, Delhi (07)');
    } finally {
      await blind.close();
    }
  });
});
