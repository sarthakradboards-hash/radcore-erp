// To pay (RAD-274): from the dashboard to a supplier's open bills, paid in part and in full from there, and a payment
// recorded on its own applied to an expense and to a Vyapar opening bill. The expense is entered through the API; an
// opening bill has no route but Vyapar's import, so it is put in as the import does, through the journal's own service.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { openFinancialYear, postEntry } from '@radcore/lib-accounts';
import { indiaDate, moneyString } from '@radcore/lib-common';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedReadyFile, stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

const APP_URL = process.env['E2E_DATABASE_URL'] ?? 'postgres://radcore_app@127.0.0.1:5432/radcore_e2e';
const SEED_URL = process.env['E2E_SEED_DATABASE_URL'] ?? 'postgres://radcore@127.0.0.1:5432/radcore_e2e';
const u = randomUUID().slice(0, 6).toUpperCase();
const SUPPLIER = `To pay supplier ${u}`;
const today = indiaDate(new Date());
let supplierId = '';
let expenseNumber = '';
let setup: APIRequestContext;

async function api<T>(request: APIRequestContext, method: 'get' | 'post', path: string, data?: unknown): Promise<T> {
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
  const res = method === 'get' ? await request.get(`/api${path}`) : await request.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } });
  expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}
const enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));

/** Vyapar's opening bills: each its row and its entry, Dr Opening Balance Equity, Cr Creditors. */
async function openingBills(partyId: string, bills: { number: string; total: string; due: string }[]): Promise<void> {
  const app = new pg.Pool({ connectionString: APP_URL, max: 1 });
  const su = new pg.Pool({ connectionString: SEED_URL, max: 1 });
  try {
    for (const b of bills) {
      const c = await su.connect();
      let id = '';
      try {
        await c.query('begin');
        await c.query("set local app.principal = 'system:e2e-to-pay'");
        id = (await c.query<{ id: string }>(`insert into radcore.opening_bills (party_id, business_date, number, document_date, total, due_date, place_of_supply)
          values ($1, $2, $3, $4, $5, $4, '27') returning id`, [partyId, today, b.number, b.due, b.total])).rows[0]!.id;
        await c.query('commit');
      } finally {
        c.release();
      }
      const amount = moneyString().parse(b.total);
      await runInTransaction(createDatabase(app), { readOnly: false, isolation: 'read committed' }, { kind: 'system', name: 'e2e-to-pay', permissions: [] },
        randomUUID(), async (ctx) => {
          await openFinancialYear(ctx, today);
          await postEntry(ctx, { kind: 'opening', businessDate: today, source: { table: 'opening_bills', id },
            lines: [{ account: { system: 'opening_equity' }, debit: amount }, { account: { system: 'creditors' }, partyId, credit: amount }] });
        });
    }
  } finally {
    await app.end();
    await su.end();
  }
}

test.beforeAll(async ({ baseURL }) => {
  setup = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `E2E To pay setup ${u}` })).email);
  const r = setup;
  supplierId = (await api<{ id: string }>(r, 'post', '/parties', { name: SUPPLIER, kinds: ['supplier'], gstin: null, pan: null, composition: false,
    stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null })).id;
  // The year first: an expense posts into it.
  await openingBills(supplierId, [{ number: `VY1-${u}`, total: '50.00', due: '2026-03-15' }, { number: `VY2-${u}`, total: '40.00', due: '2026-04-01' }]);
  const chart = await api<{ items: { id: string; type: string; controlKind: string }[] }>(r, 'get', `/accounts?input=${enc({})}`);
  const { id: accountId } = await api<{ id: string }>(r, 'post', '/accounts',
    { name: `To pay cost ${u}`, parentId: chart.items.find((a) => a.type === 'expense' && a.controlKind === 'none')!.id });
  const { id: categoryId } = await api<{ id: string }>(r, 'post', '/expense-categories',
    { name: `To pay category ${u}`, credit: 'blocked', blockedClause: '(b)(i)', accountIds: [accountId] });
  const { id } = await api<{ id: string }>(r, 'post', '/expenses', { businessDate: today, supplierId, supplierInvoiceNumber: `INV-${u}`,
    supplierInvoiceDate: today, supplierGstin: null, payFromAccountId: null, statedTotal: '100', fileId: await seedReadyFile('expense_bill'), notes: null,
    lines: [{ categoryId, accountId, description: null, taxable: '100', gstRate: '0', cgst: '0', sgst: '0', igst: '0' }] });
  await api(r, 'post', `/expenses/${id}/post`, { id });
  expenseNumber = `INV-${u}`;
});
test.afterAll(async () => { await setup?.dispose(); });

const main = (page: Page) => page.locator('#main');
const card = (page: Page, term: string) => main(page).locator(`dt:text-is("${term}") + dd`).first();
const bill = (page: Page, number: string) => main(page).getByRole('row').filter({ hasText: number });

test('pay a supplier from To pay, then apply a recorded payment to an expense and to an opening bill', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/dashboard');
  await main(page).locator('.dash-kpi', { hasText: 'To pay' }).getByRole('link').click();
  await expect(page).toHaveURL(/\/accounts\/to-pay$/);
  await expect(main(page).getByRole('row').filter({ hasText: SUPPLIER })).toContainText('₹190.00');
  await expectAccessible(page);

  await main(page).getByRole('link', { name: SUPPLIER }).click();
  await expect(card(page, 'Owed')).toHaveText('₹190.00');
  await expect(bill(page, expenseNumber)).toContainText('₹100.00');
  await page.getByRole('button', { name: 'Register payment', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Register payment' });
  // The page isn't about one bill, so the dialog says which it starts on: the one due first.
  await expect(dialog).toContainText(`Starts with bill VY1-${u}`);
  await expect(dialog.getByLabel('Amount', { exact: true })).toHaveValue('50.00');
  await dialog.getByLabel('Amount', { exact: true }).fill('80.00');
  await dialog.getByLabel(new RegExp(`^Pay ${expenseNumber}`)).fill('30.00');
  const account = dialog.getByLabel('Money account');
  await account.selectOption({ label: (await account.locator('option', { hasText: /bank/i }).first().textContent())! });
  await dialog.getByRole('button', { name: 'Register payment' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(card(page, 'Owed')).toHaveText('₹110.00');
  await expect(bill(page, `VY1-${u}`)).toHaveCount(0);
  await expect(bill(page, expenseNumber)).toContainText('₹70.00');

  await page.goto('/accounts/payments/new');
  await page.getByRole('radio', { name: /^A payment/ }).check();
  const box = page.getByRole('combobox', { name: 'Supplier' });
  const option = page.getByRole('option', { name: new RegExp(`^${SUPPLIER}`) }).first();
  await expect(async () => {
    await box.fill('');
    await box.fill(SUPPLIER);
    await expect(option).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
  await option.click();
  await page.getByLabel('Amount', { exact: true }).fill('30.00');
  const from = page.getByLabel('Money account');
  await from.selectOption({ label: (await from.locator('option', { hasText: /bank/i }).first().textContent())! });
  await page.getByRole('button', { name: 'Record it' }).click();
  await page.getByLabel(new RegExp(`^Apply to VY2-${u}`)).fill('20.00');
  await page.getByLabel(new RegExp(`^Apply to ${expenseNumber}`)).fill('10.00');
  await page.getByRole('button', { name: 'Apply it' }).click();
  await expect(main(page).getByText('Applied to 2 bill(s).')).toBeVisible();

  await page.goto(`/accounts/to-pay/${supplierId}`);
  await expect(card(page, 'Owed')).toHaveText('₹80.00');
  await expect(bill(page, `VY2-${u}`)).toContainText('₹20.00');
  await expect(bill(page, expenseNumber)).toContainText('₹60.00');
  // At a desk and on the narrowest phone, with a picture of each for the reviewers (e2e.yml keeps e2e/pictures).
  for (const width of [1366, 320]) {
    await page.setViewportSize({ width, height: 800 });
    for (const [name, path] of [['list', '/accounts/to-pay'], ['supplier', `/accounts/to-pay/${supplierId}`]] as const) {
      await page.goto(path);
      await expect(card(page, 'Owed')).toBeVisible();
      await expect(main(page).getByRole('row').filter({ hasText: name === 'list' ? SUPPLIER : expenseNumber })).toBeVisible();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      await expectAccessible(page);
      await page.screenshot({ path: `e2e/pictures/to-pay-${name}-${width}.png`, fullPage: true });
    }
  }
});
