// RAD-243 (MST-07, AC-06): a party's page shows what they owe with a link to their statement, and their quotes, orders,
// documents, jobs and payments in tabs (RAD-248: returns, credit notes, bookings, jobs, and a supplier's purchases). A list is
// read only when its tab is open, and only by someone holding its key.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { inMore } from './more.ts';
import { apiSignIn, seedOwnScope, seedPerson, seedRole, stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ storageState: stateFor('admin') });

const R = randomUUID().slice(0, 6).toUpperCase();
const today = indiaDate(new Date());
const enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));
let partyId = '';
let supplierId = '';
let itemId = '';

async function send<T>(api: APIRequestContext, path: string, data: unknown): Promise<T> {
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
  const res = await api.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } });
  expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

test.beforeAll(async ({ browser, baseURL }) => {
  await openYearFor(today);
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  try {
    const r = admin.request;
    const { id: categoryId } = await send<{ id: string }>(r, '/item-categories', { name: `History goods ${R}` });
    const { units } = (await (await r.get(`/api/units-of-measure?input=${enc({})}`)).json()) as { units: { code: string }[] };
    const item = await send<{ id: string }>(r, '/items', { sku: `HI-${R}`, name: `History item ${R}`, categoryId, hsn: '8471', unit: units[0]!.code,
      barcode: null, serialised: false, hasChassis: false, purchasePrice: '100' });
    partyId = (await send<{ id: string }>(r, '/parties', { name: `History customer ${R}`, kinds: ['customer'], gstin: null, pan: null, composition: false,
      stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null })).id;
    itemId = item.id;
    const lines = [{ itemId: item.id, qty: '1', rate: '150', discountPercent: '0' }];
    await send(r, '/sales/quotes', { partyId, businessDate: today, validUntil: null, notes: null, lines });
    await send(r, '/sales/orders', { partyId, businessDate: today, notes: null, lines });
    supplierId = (await send<{ id: string }>(r, '/parties', { name: `History supplier ${R}`, kinds: ['supplier'], gstin: null, pan: null, composition: false,
      stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null })).id;
    await send(r, '/purchasing/orders', { supplierId, businessDate: today, expectedBy: null, notes: null, lines: [{ itemId: item.id, qty: '1', rate: '100' }] });
    // A receipt with no bill to set it against: the customer is in credit by it.
    const accounts = (await (await r.get(`/api/money-accounts?input=${enc({})}`)).json()) as { items: { id: string; cash: boolean }[] };
    await send(r, '/payments', { kind: 'receipt', partyId, businessDate: today, amount: '25.00', accountId: accounts.items.find((a) => !a.cash)!.id });
  } finally {
    await admin.close();
  }
});

const main = (page: Page) => page.locator('#main');
const balance = (page: Page) => main(page).getByRole('group', { name: 'Balance' });
const rows = (page: Page, name: string) => main(page).getByRole('table', { name: `${name} of this party` }).locator('tbody tr[data-row]');
/** The list and statement reads the page makes, by their first path segments. */
function reads(page: Page): string[] {
  const seen: string[] = [];
  page.on('request', (q) => {
    const m = /\/api\/((?:sales\/(?:quotes|orders|deliveries|delivery-returns|invoices|credit-notes|bookings)|jobs\/register|payments|purchasing\/(?:orders|receipts|bills|returns))(?=\?)|parties\/[^/]+\/statement)/.exec(q.url());
    if (m !== null) seen.push(m[1]!.replace(/^parties\/.*\//, ''));
  });
  return seen;
}

test('shows the balance, the statement link and each list in its tab, read only once opened', async ({ page }) => {
  const seen = reads(page);
  await page.goto(`/admin/parties/${partyId}`);
  await expect(balance(page)).toContainText('In advance or credit');
  await expect(balance(page)).toContainText('₹25.00');
  await expect(balance(page)).not.toContainText('Of it overdue');
  await expect(rows(page, 'Quotes')).toHaveCount(1);
  expect([...new Set(seen)].sort()).toEqual(['sales/quotes', 'statement']);

  // A customer has no purchase history.
  await expect(main(page).getByRole('tab', { name: 'Purchase orders' })).toHaveCount(0);

  // By keyboard: the arrows move along the tabs and open each.
  await main(page).getByRole('tab', { name: 'Quotes' }).focus();
  const next = () => page.keyboard.press('ArrowRight');
  await next();
  await expect(rows(page, 'Orders')).toHaveCount(1);
  for (const empty of ['No deliveries here.', 'No returns here.', 'No invoices here.', 'No credit notes here.', 'No bookings here.', 'No jobs here.']) {
    await next();
    await expect(main(page).getByText(empty)).toBeVisible();
  }
  await next();
  await expect(rows(page, 'Payments')).toContainText('₹25.00');

  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expectAccessible(page);
  await page.setViewportSize(wide);

  await main(page).getByRole('link', { name: 'Open statement' }).click();
  await expect(page).toHaveURL(new RegExp(`/accounts/collect/${partyId}$`));
});

test('a quote and an order in the history say what the lists say', async ({ page }) => {
  // The real rows, with the fields that make the lists add their words.
  await page.route(/\/api\/sales\/(quotes|orders)\?/, async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { items: object[]; next: string | null };
    const more = route.request().url().includes('/quotes') ? { status: 'sent', validUntil: '2020-01-01' } : { waitingApproval: true };
    await route.fulfill({ response: res, json: { ...body, items: body.items.map((i) => ({ ...i, ...more })) } });
  });
  await page.goto(`/admin/parties/${partyId}`);
  await expect(rows(page, 'Quotes')).toContainText('Past its date');
  await main(page).getByRole('tab', { name: 'Orders' }).click();
  await expect(rows(page, 'Orders')).toContainText('Waiting for approval');
});

test('a merged record’s tables are named apart from the customer’s own (D-073)', async ({ page }) => {
  const kept = await send<{ id: string }>(page.request, '/parties', { name: `Kept ${R}`, kinds: ['customer'], gstin: null, pan: null, composition: false,
    stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
  const twin = await send<{ id: string }>(page.request, '/parties', { name: `Twin ${R}`, kinds: ['customer'], gstin: null, pan: null, composition: false,
    stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
  // A table is drawn only for a list with rows.
  for (const partyId of [kept.id, twin.id]) {
    await send(page.request, '/sales/quotes', { partyId, businessDate: today, validUntil: null, notes: null, lines: [{ itemId, qty: '1', rate: '150', discountPercent: '0' }] });
  }
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
  const merged = await page.request.put(`/api/parties/${twin.id}/merge`, { data: { id: twin.id, into: kept.id, reason: 'E2E: one customer' },
    headers: { 'idempotency-key': randomUUID(), origin } });
  expect(merged.status(), await merged.text()).toBe(200);
  await page.goto(`/admin/parties/${kept.id}`);
  // On a wide screen the history is its own tab.
  const tab = main(page).getByRole('tab', { name: 'History' });
  if (await tab.isVisible()) await tab.click();
  await expect(main(page).getByRole('table', { name: 'Quotes of this party' })).toBeVisible();
  await expect(main(page).getByRole('table', { name: `Quotes of Twin ${R}, merged here` })).toBeVisible();
  await expectAccessible(page);
});

test('a supplier has its purchase history too', async ({ page }) => {
  const seen = reads(page);
  await page.goto(`/admin/parties/${supplierId}`);
  await main(page).getByRole('tab', { name: 'Purchase orders' }).click();
  await expect(rows(page, 'Purchase orders')).toHaveCount(1);
  expect(seen).not.toContain('purchasing/receipts');
  for (const [tab, empty] of [['Goods receipts', 'No goods receipts here.'], ['Purchase bills', 'No bills here.'], ['Supplier returns', 'No returns here.']] as const) {
    await main(page).getByRole('tab', { name: tab }).click();
    await expect(main(page).getByText(empty)).toBeVisible();
  }
  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expectAccessible(page);
  await page.setViewportSize(wide);
  // D-047: the statement is the customer's side; what we owe a supplier is on To pay.
  await main(page).getByRole('link', { name: 'What we owe them' }).click();
  await expect(page).toHaveURL(new RegExp(`/accounts/to-pay/${supplierId}$`));
});

test('a balance that failed to load keeps the focus when “Try again” loads it', async ({ page, pageProblems }) => {
  await page.route('**/statement?*', (route) => route.abort());
  await page.goto(`/admin/parties/${partyId}`);
  const retry = balance(page).getByRole('button', { name: 'Try again' });
  await expect(retry).toBeVisible({ timeout: 30_000 });
  await page.unroute('**/statement?*');
  await retry.press('Enter');
  await expect(balance(page)).toContainText('₹25.00');
  await expect(balance(page)).toBeFocused();
  // The reads stopped on purpose above.
  pageProblems.splice(0);
});

test.describe('other people', () => {
  // Signed out to start with: a sign-in carrying the admin's cookie would end the admin's session.
  test.use({ storageState: { cookies: [], origins: [] } });
  async function as(page: Page, baseURL: string, role: string) {
    const own = await apiSignIn(baseURL, (await seedPerson(role)).email);
    await page.context().addCookies((await own.storageState()).cookies);
    await own.dispose();
  }

  test('with parties:read only there is no balance and no history, and neither is asked for', async ({ page, baseURL }) => {
    await seedRole('history_none', 'E2E history, parties only', ['session:read', 'parties:read']);
    await as(page, baseURL!, 'history_none');
    const seen = reads(page);
    await page.goto(`/admin/parties/${partyId}`);
    await expect(main(page).getByRole('heading', { level: 1, name: `History customer ${R}` })).toBeVisible();
    await expect(balance(page)).toHaveCount(0);
    await expect(main(page).getByRole('tab')).toHaveCount(0);
    expect(seen).toEqual([]);
  });

  test.describe('a seller who does not manage the customer', () => {
    test.use({ expectedStatuses: [404] });
    test('sees no balance and no error', async ({ page, baseURL }) => {
      await seedRole('history_own', 'E2E history, own receivables', ['session:read', 'parties:read', 'receivables:read']);
      await seedOwnScope('history_own', 'receivables:read');
      await as(page, baseURL!, 'history_own');
      const refused = page.waitForResponse((r) => r.url().includes('/statement') && r.status() === 404);
      await page.goto(`/admin/parties/${partyId}`);
      await refused;
      await expect(balance(page)).toHaveCount(0);
      await expect(main(page).getByRole('link', { name: 'Open statement' })).toHaveCount(0);
      await expect(main(page).getByRole('alert')).toHaveCount(0);
    });
  });
});

// RAD-277: a second courier stood in the facts' heading column and moved every fact after it one place.
test('an order with two couriers keeps each fact beside its heading, long names wrapping', async ({ page }) => {
  const long = `Courier-${'x'.repeat(120)}`;
  await page.route(/\/api\/sales\/deliveries\?/, async (route) => {
    const body = (await (await route.fetch()).json()) as { items: unknown[] };
    body.items = [['D-1', 'Blue Dart'], ['D-2', long]].map(([number, name]) => ({ id: number, number, status: 'posted', courier: { name, trackingNumber: null, deliveredOn: null } }));
    await route.fulfill({ json: body });
  });
  const list = await page.request.get(`/api/sales/orders?input=${enc({ filter: { partyId }, limit: 20 })}`);
  expect(list.status(), await list.text()).toBe(200);
  const { items } = (await list.json()) as { items: { id: string }[] };
  await page.goto(`/sales/orders/${items[0]!.id}`);
  const facts = page.locator('dl.admin-facts[aria-label="Facts"]');
  await expect(facts).toContainText('Blue Dart');
  await expect(facts).toContainText(long);
  for (const width of [1024, 1366, 390]) {
    await page.setViewportSize({ width, height: 800 });
    // Each heading is followed by its one value, on the same line and to its right.
    const astray = await facts.evaluate((dl) => [...dl.querySelectorAll('dt')].filter((dt) => {
      const dd = dt.nextElementSibling, a = dt.getBoundingClientRect(), b = dd?.getBoundingClientRect();
      return dd?.tagName !== 'DD' || (dd.nextElementSibling !== null && dd.nextElementSibling.tagName !== 'DT') || Math.abs(b!.top - a.top) > 2 || b!.left < a.right;
    }).map((dt) => dt.textContent));
    expect(astray, `at ${width}`).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `sideways at ${width}`).toBeLessThanOrEqual(0);
  }
});

// D-073: two records of one customer. A merged one is switched off, points at the one kept, and that one shows its history.
test('merges one record into another, shows it under Also, and undoes it', async ({ page }) => {
  const add = (name: string) => send<{ id: string }>(page.request, '/parties', { name, kinds: ['customer'], gstin: null, pan: null, composition: false,
    stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
  const [kept, twice] = [`Merge kept ${R}`, `Merge twice ${R}`];
  const { id: keptId } = await add(kept);
  const { id: twiceId } = await add(twice);
  await page.goto(`/admin/parties/${twiceId}`);
  await inMore(page, 'Merge into another record');
  const dialog = page.getByRole('dialog', { name: `Merge ${twice} into another record?` });
  await expect(dialog).toContainText(`Orders, leads or jobs still open on ${twice} finish on it.`);
  await dialog.getByRole('combobox', { name: 'Record to keep' }).fill(kept);
  await page.getByRole('option', { name: kept }).click();
  await dialog.getByRole('textbox', { name: 'Reason' }).fill('Entered twice');
  await expectAccessible(page);
  await dialog.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(main(page).getByRole('link', { name: kept })).toBeVisible();
  await main(page).getByRole('link', { name: kept }).click();
  await expect(page).toHaveURL(new RegExp(keptId));
  await expect(main(page).getByRole('heading', { name: `Also: ${twice}` })).toBeVisible();
  await page.goto(`/admin/parties/${twiceId}`);
  await inMore(page, 'Undo merge');
  const undo = page.getByRole('dialog', { name: `Undo the merge of ${twice}?` });
  await undo.getByRole('textbox', { name: 'Reason' }).fill('Two people after all');
  await undo.getByRole('button', { name: 'Undo merge' }).click();
  await expect(main(page).getByText('Merged into')).toHaveCount(0);
});
