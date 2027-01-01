// CRM on the board and the lead's page (RAD-224; BRD AC-04): a lead is added on the board, quoted (its customer made in
// Masters, the lead converted, the quotation linked both ways), moved by keyboard, marked lost with a reason and won; and
// a phone two customers share asks which one.
import { randomInt, randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { gstinCheckChar } from '../packages/lib-common/src/identity.ts';
import { expect, expectAccessible, test } from './fixtures.ts';
import { inMore } from './more.ts';
import { seedPerson, stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ storageState: stateFor('admin') });

const u = randomUUID().slice(0, 6).toUpperCase();
const ITEM = `CRM scooter ${u}`;
const BUYER = `CRM buyer ${u}`;
const TWIN = `CRM twin ${u}`;
const REASON = `Too costly ${u}`;
const phone = () => `9${String(randomInt(100_000_000, 999_999_999))}`;
const SHARED = phone();

async function api<T>(request: APIRequestContext, path: string, data: unknown): Promise<T> {
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
  const res = await request.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } });
  expect(res.status(), `POST ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

test.beforeAll(async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  try {
    const r = admin.request;
    // Sending a quote needs an open year and a GST rate for its item's HSN.
    const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
    await openYearFor(indiaDate(new Date()));
    const rate = await r.put('/api/gst/rates', { data: { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' },
      headers: { 'idempotency-key': randomUUID(), origin } });
    expect(rate.status(), await rate.text()).toBe(200);
    const { id: categoryId } = await api<{ id: string }>(r, '/item-categories', { name: `CRM goods ${u}` });
    await api(r, '/items', { sku: `CRM-${u}`, name: ITEM, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '30000' });
    await api(r, '/lead-lists/lost-reasons', { label: REASON });
    for (const name of [`${TWIN} one`, `${TWIN} two`]) {
      await api(r, '/parties', { name, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: SHARED, email: null,
        addressLine1: null, addressLine2: null, city: null, pincode: null });
    }
  } finally {
    await admin.close();
  }
});

const btn = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const column = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const bar = (page: Page) => page.getByRole('list', { name: 'Stage' }).getByRole('listitem');
/** The page at 320 px: nothing sideways, and axe clean. */
async function narrow(page: Page) {
  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expectAccessible(page);
  await page.setViewportSize(wide);
}
/** Quick create at the top of the New column, then the new lead's page. */
async function quickAdd(page: Page, number: string, name: string) {
  await page.goto('/crm/board');
  await btn(page, 'Quick add a lead').click();
  const form = page.getByRole('form', { name: 'Quick add a lead' });
  await form.getByLabel('Phone').fill(number);
  await form.getByLabel('Name').fill(name);
  // The column is narrow: one box under the other, never two side by side (RAD-277).
  const boxes = await Promise.all([form.getByLabel('Phone').boundingBox(), form.getByLabel('Name').boundingBox()]);
  expect(boxes[1]!.y).toBeGreaterThanOrEqual(boxes[0]!.y + boxes[0]!.height);
  await form.getByRole('button', { name: 'Add the lead' }).click();
  await column(page, 'New').getByRole('link', { name, exact: true }).click();
  await expect(page).toHaveURL(/\/crm\/leads\/[0-9a-f-]{36}$/);
}
async function quoteLead(page: Page) {
  await page.getByRole('link', { name: 'New quotation', exact: true }).click();
  const line = page.getByRole('group', { name: /^Line 1\b/ });
  await line.getByRole('combobox', { name: 'Item' }).fill(ITEM);
  await page.getByRole('option', { name: ITEM }).first().click();
  await line.getByLabel('Rate').fill('45000');
  await btn(page, 'Save the quote').click();
}

test('AC-04: a lead added on the board becomes a customer with a quotation', async ({ page }) => {
  await quickAdd(page, phone(), BUYER);
  await expect(bar(page)).toHaveText(['New (now)', 'Contacted', 'Interested', 'Meeting booked', 'Converted']);
  const leadPath = new URL(page.url()).pathname;
  await quoteLead(page);
  await expect(page).toHaveURL(/\/sales\/quotes\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('definition').filter({ hasText: BUYER })).toBeVisible();
  await page.getByRole('navigation', { name: 'Related records' }).getByRole('link', { name: 'Lead', exact: true }).click();
  await expect(page).toHaveURL(leadPath);
  await page.goBack();

  // Back after saving, or the address opened again: the quotation is linked and there is no form to lose.
  const linked = page.getByRole('main').getByRole('link', { name: 'Quotation Draft' });
  await page.goBack();
  await expect(linked).toBeVisible();
  await expect(btn(page, 'Save the quote')).toHaveCount(0);
  await page.goto(`${leadPath}/quote`);
  await expect(linked).toBeVisible();
  await expect(btn(page, 'Save the quote')).toHaveCount(0);

  await page.goto(leadPath);
  await expect(bar(page).last()).toHaveText('Converted (now)');
  await expect(page.getByRole('navigation', { name: 'Quotations and orders' }).getByRole('link', { name: 'Quotation Draft' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'New quotation', exact: true })).toHaveCount(0);
  await expectAccessible(page);
  await narrow(page);
});

/** The rate field of the quotation's first line, and the address boxes that belong to a new customer. */
const rate = (page: Page) => page.getByRole('group', { name: /^Line 1\b/ }).getByLabel('Rate');
const hint = (page: Page) => page.getByRole('status').filter({ hasText: /^Needed/ });

test('RAD-235: a new customer’s address is needed at the limit, not below it, and follows the total', async ({ page, pageProblems }) => {
  await quickAdd(page, phone(), `${BUYER} big`);
  await page.getByRole('link', { name: 'New quotation', exact: true }).click();
  const line = page.getByRole('group', { name: /^Line 1\b/ });
  await line.getByRole('combobox', { name: 'Item' }).fill(ITEM);
  await page.getByRole('option', { name: ITEM }).first().click();

  // Below the limit the page says when they are needed; at it they are needed; back below, that again, whatever was typed.
  await rate(page).fill('40000');
  await expect(hint(page)).toContainText('Needed when the total with GST');
  await rate(page).fill('50000');
  await expect(hint(page)).toContainText('Needed: this quote');
  await expect(page.getByLabel('Address (needed)')).toBeVisible();
  await page.getByLabel('City (needed)').fill('Pune');
  await rate(page).fill('47619.05');
  await expect(hint(page)).toContainText('Needed when the total with GST');
  await expect(page.getByLabel('City', { exact: true })).toHaveValue('Pune');

  // 47,619.05 is exactly 50,000.00 with 5% GST, below the limit before GST: the page says when it is needed, the server asks, and names the boxes still empty.
  await btn(page, 'Save the quote').click();
  await expect(page.getByRole('alert').filter({ hasText: 'address, city and PIN code' })).toBeVisible();
  expect(pageProblems.splice(0)).toEqual([expect.stringMatching(/^HTTP 422: POST .*\/quote$/)]);
  await narrow(page);
  // The refusal lands on the boxes, and what was typed stays.
  await expect(page.getByLabel('Address', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('City', { exact: true })).toHaveValue('Pune');
  await page.getByLabel('Address', { exact: true }).fill('4 Test Road');
  await page.getByLabel('PIN code', { exact: true }).fill('411019');
  await btn(page, 'Save the quote').click();
  await expect(page).toHaveURL(/\/sales\/quotes\/[0-9a-f-]{36}$/);
});

test('a phone two customers share asks which; a card moves by keyboard; lost takes a reason, then won', async ({ page, pageProblems }) => {
  const name = `CRM shared ${u}`;
  await quickAdd(page, SHARED, name);
  const leadPath = new URL(page.url()).pathname;

  await page.goto('/crm/board');
  await column(page, 'New').getByRole('button', { name: `Move to… ${name}` }).press('Enter');
  await page.getByRole('menuitem', { name: 'Move to Lost' }).press('Enter');
  const lost = page.getByRole('dialog');
  await lost.getByLabel('Why it was lost').selectOption({ label: REASON });
  await lost.getByRole('button', { name: 'Move it' }).click();
  await expect(column(page, 'Lost').getByRole('link', { name, exact: true })).toBeFocused();
  await narrow(page);

  await page.goto(leadPath);
  await expect(bar(page)).toHaveText(['Lost (now)']);
  await btn(page, 'Mark as converted').press('Enter');
  await expect(bar(page).last()).toHaveText('Converted (now)');
  await expect(page.getByRole('heading', { level: 1, name })).toBeFocused();
  await btn(page, 'Mark as lost').click();
  await lost.getByLabel('Why it was lost').selectOption({ label: REASON });
  await lost.getByRole('button', { name: 'Move it' }).click();
  await expect(bar(page)).toHaveText(['Lost (now)']);
  await expect(page.getByRole('heading', { level: 1, name })).toBeFocused();

  await quoteLead(page);
  await expect(page.getByRole('alert').filter({ hasText: 'More than one customer could be meant' })).toBeVisible();
  await narrow(page);
  expect(pageProblems.splice(0)).toEqual([expect.stringMatching(/^HTTP 422: POST .*\/quote$/)]);
  await page.getByRole('combobox', { name: 'Existing customer (optional)' }).fill(TWIN);
  await page.getByRole('option', { name: `${TWIN} two` }).click();
  await btn(page, 'Save the quote').click();
  await expect(page).toHaveURL(/\/sales\/quotes\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('definition').filter({ hasText: `${TWIN} two` })).toBeVisible();
});

test('a declined quote lets the lead be quoted again; a GSTIN the found customer lacks asks which', async ({ page, pageProblems }) => {
  const name = `CRM again ${u}`;
  await quickAdd(page, phone(), name);
  const leadPath = new URL(page.url()).pathname;
  await quoteLead(page);
  await btn(page, 'Mark as sent').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Mark as sent' }).click();
  await inMore(page, 'Close it');
  await page.getByRole('dialog').getByRole('button', { name: 'Close it' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.goto(leadPath);
  await page.getByRole('link', { name: 'New quotation', exact: true }).click();
  const gstin = `27AAAPL${String(randomInt(1000, 9999))}C1Z`;
  await page.getByLabel('GSTIN (optional)').fill(gstin + gstinCheckChar(gstin));
  const line = page.getByRole('group', { name: /^Line 1\b/ });
  await line.getByRole('combobox', { name: 'Item' }).fill(ITEM);
  await page.getByRole('option', { name: ITEM }).first().click();
  await line.getByLabel('Rate').fill('45000');
  await btn(page, 'Save the quote').click();
  await expect(page.getByRole('alert').filter({ hasText: 'More than one customer could be meant' })).toBeVisible();
  expect(pageProblems.splice(0)).toEqual([expect.stringMatching(/^HTTP 422: POST .*\/quote$/)]);
  await page.getByLabel('GSTIN (optional)').fill('');
  await btn(page, 'Save the quote').click();
  await expect(page).toHaveURL(/\/sales\/quotes\/[0-9a-f-]{36}$/);
  await page.goto(leadPath);
  await expect(page.getByRole('navigation', { name: 'Quotations and orders' }).getByRole('link')).toHaveCount(2);
});

test('a failed background refresh keeps what was typed', async ({ page }) => {
  await quickAdd(page, phone(), `CRM offline ${u}`);
  await page.getByRole('link', { name: 'New quotation', exact: true }).click();
  await page.getByLabel('Notes').fill('typed before the line dropped');
  let dropped = 0;
  await page.route(/\/api\/(leads|sales\/quotes)\b/, (route) => { dropped += 1; return route.abort('aborted'); });
  // What coming back to the tab does: the reads run again, with their two retries.
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => dropped, { timeout: 15_000 }).toBeGreaterThanOrEqual(6);
  await expect(page.getByLabel('Notes')).toHaveValue('typed before the line dropped');
  await page.unroute(/\/api\/(leads|sales\/quotes)\b/);
});

test('a quotation made meanwhile is never called saved, and the typed lines stay', async ({ page }) => {
  await quickAdd(page, phone(), `CRM two tabs ${u}`);
  const leadPath = new URL(page.url()).pathname;
  await page.getByRole('link', { name: 'New quotation', exact: true }).click();
  const line = page.getByRole('group', { name: /^Line 1\b/ });
  await line.getByRole('combobox', { name: 'Item' }).fill(ITEM);
  await page.getByRole('option', { name: ITEM }).first().click();
  await line.getByLabel('Rate').fill('41000');
  // A second tab saves first.
  const other = await page.context().newPage();
  await other.goto(`${leadPath}/quote`);
  const theirs = other.getByRole('group', { name: /^Line 1\b/ });
  await theirs.getByRole('combobox', { name: 'Item' }).fill(ITEM);
  await other.getByRole('option', { name: ITEM }).first().click();
  await theirs.getByLabel('Rate').fill('45000');
  await btn(other, 'Save the quote').click();
  await expect(other).toHaveURL(/\/sales\/quotes\/[0-9a-f-]{36}$/);
  await other.close();

  await btn(page, 'Save the quote').click();
  await expect(page.getByRole('alert').filter({ hasText: 'Not saved' })).toBeVisible();
  await expect(line.getByLabel('Rate')).toHaveValue('41000');
  await expect(page.getByRole('link', { name: 'Open that quotation' })).toBeVisible();
});

test('D-080: deactivating a person hands their open leads to the one chosen', async ({ page }) => {
  const leaver = await seedPerson('admin', { name: `E2E Leaver ${u}` });
  const taker = await seedPerson('admin', { name: `E2E Taker ${u}` });
  const name = `CRM held ${u}`;
  const { id } = await api<{ id: string }>(page.request, '/leads', { phone: phone(), name, source: 'manual' });
  await api(page.request, `/leads/${id}/owner`, { owner: leaver.id });

  await page.goto('/admin/users');
  await page.getByLabel(/^Search by name/).fill(leaver.name);
  await btn(page, 'Show').click();
  await btn(page, `Actions for ${leaver.name}`).click();
  await page.getByRole('menuitem', { name: 'Deactivate' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Open leads they hold: 1.');
  await dialog.getByLabel('Hand them all to').selectOption(taker.id);
  await dialog.getByLabel('Reason').fill('Left the team');
  await narrow(page);
  await dialog.getByRole('button', { name: 'Deactivate', exact: true }).click();
  await expect(dialog).toHaveCount(0);

  await page.goto(`/crm/leads?owner=${taker.id}`);
  await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
  await expect(btn(page, 'One person’s')).toHaveAttribute('aria-pressed', 'true');
  await btn(page, 'All I can see').click();
  await expect(page).toHaveURL(/\/crm\/leads$/);
  await expect(btn(page, 'One person’s')).toHaveCount(0);
});

// D-086: the Edit window sends the version it was filled from, so a save over someone else's change is refused.
test('a lead changed after its Edit window opened is not saved over', async ({ page, pageProblems }) => {
  await quickAdd(page, phone(), `CRM stale ${u}`);
  const id = new URL(page.url()).pathname.split('/').at(-1)!;
  await inMore(page, 'Edit details');
  const dialog = page.getByRole('dialog', { name: 'Edit details' });
  await dialog.getByLabel('Notes').fill('typed in the window');
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
  const res = await page.request.patch(`/api/leads/${id}`, { data: { notes: 'changed meanwhile' }, headers: { 'idempotency-key': randomUUID(), origin } });
  expect(res.status(), await res.text()).toBe(200);
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Someone changed this lead after you opened it.');
  await expect(dialog.getByLabel('Notes')).toHaveValue('typed in the window');
  expect(pageProblems.splice(0)).toEqual([expect.stringMatching(/^HTTP 422: PATCH .*\/leads\/[0-9a-f-]{36}$/)]);
});
