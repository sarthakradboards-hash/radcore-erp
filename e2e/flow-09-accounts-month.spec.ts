// A month in accounts (RAD-171, M5-22, flow 9), in a real browser against the real API, database and worker. Accounts
// records a receipt, a payment and two expenses (one in cash past the day's limit, which the owner approves), uploads the
// bank's statement and matches it, produces GSTR-1 and downloads its portal file, produces GSTR-3B with a 4(B)(2)
// reversal, pays the tax, marks both returns filed and locks the books; then an entry dated in the closed month is refused
// in words. All of it is made-up data. The month is two months back: it has ended, so it can be filed, and no other
// journey posts in it. Sales are flows 1 and 2, so the month's two invoices are seeded (e2e/seed-month.ts).
// A month is filed once per database, so the steps never retry: run it again on a freshly migrated database.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { formatDate, formatMoney, gstinCheckChar, indiaDate } from '@radcore/lib-common';
import type { APIRequestContext, Browser, Locator, Page } from '@playwright/test';
import { axeViolations, expect, test } from './fixtures.ts';
import { apiSignIn, seedCompany, seedPerson, type Person } from './people.ts';
import { seedMonthSales, type MonthSale } from './seed-month.ts';
import { openYearFor } from './seed-stock.ts';
import { monthText } from '../apps/web/lib/month.ts';

test.describe.configure({ mode: 'serial', timeout: 240_000, retries: 0 });
// The refusals the month meets on purpose, and an upload the worker hasn't checked yet.
test.use({ expectedStatuses: [409, 422], actionTimeout: 30_000 });

const today = indiaDate(new Date());
/** The month two before this one, as YYYY-MM. */
const MONTH = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 3, 1)).toISOString().slice(0, 7);
const SAID = monthText(MONTH); // as the screens say it
const day = (n: number) => `${MONTH}-${String(n).padStart(2, '0')}`;
const LAST = new Date(Date.UTC(Number(MONTH.slice(0, 4)), Number(MONTH.slice(5, 7)), 0)).toISOString().slice(0, 10);
const dmy = (iso: string) => iso.split('-').reverse().join('-');
const u = randomUUID().slice(0, 6).toUpperCase();

const BANK = `Month Bank ${u}`;
const SUPPLIER = `Month Transport ${u}`;
const BILL = `MT/${u}`;
// The deposit names the customer, so the worker matches it on its own; the withdrawal names no one, so a person does.
const NARRATION = { in: `NEFT MONTH MOTORS ${u}`, out: `IMPS OUTWARD ${u}` };
const PERIOD_LOCKED = 'That day’s period is locked, so nothing can be posted on it. Choose a later day.';
const MONTH_FILED = 'A GST return for that month is filed, so what it reports can’t change.';

type Who = 'accounts' | 'owner' | 'admin';
const people = {} as Record<Who, Person>;
const states = {} as Record<Who, Awaited<ReturnType<APIRequestContext['storageState']>>>;
let sales: [MonthSale, MonthSale];
const made = { expenseAccount: '', category: '', supplierGstin: '', creditExpenseUrl: '' };

// ---- helpers
const main = (page: Page) => page.locator('main');
const h1 = (page: Page) => main(page).getByRole('heading', { level: 1 });
const dialog = (page: Page) => page.getByRole('dialog');
const btn = (scope: Page | Locator, name: string | RegExp) => scope.getByRole('button', { name, exact: typeof name === 'string' });
const said = (page: Page, text: string | RegExp) => expect(page.getByRole('status').filter({ hasText: text }).first()).toBeAttached({ timeout: 20_000 });
const alerts = (page: Page) => page.locator('main [role="alert"], [role="dialog"] [role="alert"], .kit-field-error')
  .allInnerTexts().then((all) => all.map((a) => a.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' | '));
const field = (scope: Page | Locator, label: string) => scope.getByLabel(label, { exact: true });
const rowWith = (scope: Page | Locator, text: string | RegExp) => scope.getByRole('row').filter({ hasText: text });

async function as(page: Page, who: Who): Promise<void> {
  await page.goto('about:blank');
  await page.context().clearCookies();
  await page.context().addCookies(states[who].cookies);
}
/** Opens a page and waits for React to take it over, so what is typed is kept. */
async function open(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await page.waitForFunction(() => Object.keys(document.querySelector('main') ?? {}).some((k) => k.startsWith('__reactFiber')));
}
/** Picks from a search box by name, typing again if the first answer came before the page was ready. */
async function pick(page: Page, label: string, name: string): Promise<void> {
  const box = page.getByRole('combobox', { name: label });
  const option = page.getByRole('option', { name: new RegExp(`^${name}`) }).first();
  await expect(async () => {
    await box.fill('');
    await box.fill(name);
    await expect(option).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
  await option.click();
  await expect(box).toHaveValue(new RegExp(name));
}
/** axe with WCAG 2.2 A and AA and its best practices: no serious or critical finding. */
async function strictAxe(page: Page, label: string): Promise<void> {
  const violations = await axeViolations(page, ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']);
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.length}) ${v.nodes[0]?.target.join(' ')}`), `strict axe on ${label}`).toEqual([]);
}
/** A key screen as it is now: strict axe at the desktop width, then at 320 px with no sideways scroll of the page. */
async function checkScreen(page: Page, label: string): Promise<void> {
  await strictAxe(page, label);
  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 800 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    { message: `${label} at 320 px: no sideways scroll of the page` }).toBeLessThanOrEqual(0);
  await strictAxe(page, `${label} at 320 px`);
  await page.setViewportSize(wide);
}
/** One call to the API as `who`, for what the journey starts from and for reading back what the screens did. */
async function api<T>(browser: Browser, baseURL: string, who: Who, method: 'get' | 'post', path: string, data?: unknown): Promise<T> {
  const context = await browser.newContext({ storageState: states[who], baseURL });
  try {
    const res = method === 'get' ? await context.request.get(`/api${path}`)
      : await context.request.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: new URL(baseURL).origin } });
    expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
    return (await res.json()) as T;
  } finally {
    await context.close();
  }
}
const enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  await seedCompany();
  await openYearFor(day(1));
  await openYearFor(today);
  for (const who of ['accounts', 'owner', 'admin'] as const) {
    people[who] = await seedPerson(who, { name: `E2E Month ${who} ${u}` });
    const signedIn = await apiSignIn(baseURL!, people[who].email);
    states[who] = await signedIn.storageState();
    await signedIn.dispose();
  }
  const filed = await api<{ items: { month: string; undone: boolean }[] }>(browser, baseURL!, 'accounts', 'get', `/gst/filings?input=${enc({ filter: {}, limit: 100 })}`);
  expect(filed.items.filter((f) => !f.undone), 'this database has a filed month already: run flow 9 on a freshly migrated one').toEqual([]);
  sales = await seedMonthSales(day(5), ['20000', '10000'], u);

  // What an accounts team has already set up: the bank account, the supplier, and an expense category.
  const chart = (await api<{ items: { id: string; name: string; type: string; systemKey: string | null; controlKind: string }[] }>(browser, baseURL!, 'admin', 'get', `/accounts?input=${enc({})}`)).items;
  await api(browser, baseURL!, 'admin', 'post', '/accounts', { name: BANK, parentId: chart.find((a) => a.systemKey === 'bank')!.id });
  made.expenseAccount = `Month freight ${u}`;
  const parent = chart.find((a) => a.type === 'expense' && a.controlKind === 'none')!.id;
  const account = await api<{ id: string }>(browser, baseURL!, 'admin', 'post', '/accounts', { name: made.expenseAccount, parentId: parent });
  made.category = `Month carriage ${u}`;
  await api(browser, baseURL!, 'admin', 'post', '/expense-categories', { name: made.category, credit: 'allowed', blockedClause: null, accountIds: [account.id] });

  made.supplierGstin = `27AAACT1234F1Z${gstinCheckChar('27AAACT1234F1Z')}`;
  await api(browser, baseURL!, 'admin', 'post', '/parties', { name: SUPPLIER, kinds: ['supplier'], gstin: made.supplierGstin, pan: 'AAACT1234F',
    composition: false, stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
});

test('the admin sets the first month RadCore files', async ({ page }) => {
  const LABEL = 'First month filed from RadCore';
  await as(page, 'admin');
  await open(page, '/admin/settings');
  await expect(page.getByText('The suppliers whose GST on an expense is input credit')).toBeVisible();
  await btn(page, `Actions for ${LABEL}`).click();
  await page.getByRole('menuitem', { name: 'Change' }).click();
  await dialog(page).getByRole('textbox', { name: LABEL }).fill(MONTH);
  await field(dialog(page), 'Reason').fill('E2E: the first month we file here');
  await btn(dialog(page), 'Save the setting').click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(rowWith(page, LABEL)).toContainText(SAID);
});

/** Records a receipt or a payment on the screen, dated in the month, through the month's bank account. */
async function recordMoney(page: Page, kind: 'receipt' | 'payment', party: string, date: string, amount: string): Promise<void> {
  await open(page, '/accounts/payments/new');
  await page.getByRole('radio', { name: kind === 'receipt' ? /^A receipt/ : /^A payment/ }).check();
  await pick(page, kind === 'receipt' ? 'Customer' : 'Supplier', party);
  await field(page, 'Date').fill(date);
  await field(page, 'Amount').fill(amount);
  await field(page, 'Money account').selectOption({ label: BANK });
}

test('every day: a receipt from a customer and a payment to a supplier', async ({ page }) => {
  await as(page, 'accounts');
  await recordMoney(page, 'receipt', sales[0].buyer, day(10), '23600');
  await checkScreen(page, 'record a receipt');
  await btn(page, 'Record it').click();
  await expect(main(page)).toContainText(/Receipt \S+ recorded\./, { timeout: 20_000 });
  await recordMoney(page, 'payment', SUPPLIER, day(15), '11800');
  await btn(page, 'Record it').click();
  // Past a supplier's day limit (D-050): it waits; an admin is told why there is no Approve, and the Owner posts it.
  await expect(main(page)).toContainText('is waiting for an owner’s approval', { timeout: 20_000 });
  const review = async (who: Who) => {
    await as(page, who);
    await open(page, '/approvals');
    await page.getByRole('row').filter({ hasText: SUPPLIER }).getByRole('button', { name: /^Review: / }).click();
  };
  await review('admin');
  await expect(page.getByText('Only the Owner can approve this payment.')).toBeVisible();
  await expect(btn(page, 'Approve and post')).toHaveCount(0);
  await review('owner');
  await btn(page, 'Approve and post').click();
  await btn(dialog(page), 'Approve and post').click();
  await expect(dialog(page)).toHaveCount(0);
  await as(page, 'accounts');
  await open(page, '/accounts/payments');
  await expect(rowWith(page, sales[0].buyer)).toContainText('23,600.00');
  await expect(rowWith(page, SUPPLIER)).toContainText('11,800.00');
});

type Bill = { supplier: boolean; number: string; date: string; paid: string; total: string; taxable: string; rate: string; tax: string };
/** Fills the expense form and saves the draft; answers on the draft's page. */
async function draftExpense(page: Page, b: Bill): Promise<void> {
  await open(page, '/accounts/expenses/new');
  const form = main(page).locator('form');
  if (b.supplier) {
    await pick(page, 'Supplier (optional)', SUPPLIER);
    await field(form, 'Supplier’s GSTIN').fill(made.supplierGstin);
  }
  await field(form, 'The supplier’s bill number').fill(b.number);
  await field(form, 'Date on the supplier’s bill').fill(b.date);
  await field(form, 'Date of the expense').fill(b.date);
  await form.locator('select[name="payFromAccountId"]').selectOption({ label: b.paid });
  await field(form, 'Bill total').fill(b.total);
  const line = form.getByRole('group', { name: 'Line 1', exact: true });
  await field(line, 'Category').selectOption({ label: made.category });
  await field(line, 'Account').selectOption({ label: made.expenseAccount });
  await field(line, 'Taxable (₹)').fill(b.taxable);
  await field(line, 'GST rate (%)').fill(b.rate);
  if (b.tax !== '') {
    await field(line, 'CGST (₹)').fill(b.tax);
    await field(line, 'SGST (₹)').fill(b.tax);
  }
  await form.locator('input[type="file"]').setInputFiles({ name: 'bill.pdf', mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'latin1') });
  await expect(main(page).getByText('Their bill is attached. Choose another file to replace it.')).toBeVisible({ timeout: 45_000 });
}
async function saveExpense(page: Page): Promise<void> {
  await btn(page, 'Save the draft').click();
  await expect(page).toHaveURL(/\/accounts\/expenses\/[0-9a-f-]{36}$/, { timeout: 30_000 });
}
async function postExpense(page: Page): Promise<void> {
  await btn(page, 'Post it').click();
  await btn(dialog(page), 'Post it').click();
}

test('every day: an expense on credit, and one in cash past the day’s limit that the owner approves', async ({ page }) => {
  await as(page, 'accounts');
  await draftExpense(page, { supplier: true, number: BILL, date: day(12), paid: 'On credit to the supplier', total: '11800', taxable: '10000', rate: '18', tax: '900' });
  await checkScreen(page, 'record an expense');
  await saveExpense(page);
  made.creditExpenseUrl = new URL(page.url()).pathname;
  await postExpense(page);
  await said(page, /^Posted as /);

  await draftExpense(page, { supplier: false, number: `CASH/${u}`, date: day(18), paid: 'Cash', total: '15000', taxable: '15000', rate: '0', tax: '' });
  await saveExpense(page);
  const cashUrl = new URL(page.url()).pathname;
  await postExpense(page);
  await expect(main(page)).toContainText('Paid in cash past the day’s limit: it waits for an owner’s approval, which posts it.', { timeout: 20_000 });

  await as(page, 'owner');
  await open(page, '/accounts/expenses/approvals');
  await btn(page, new RegExp(`^Review request \\d+, by ${people.accounts.name}`)).click();
  await expect(main(page).locator('dl[aria-label="What approving posts"]')).toContainText('₹15,000.00');
  // Its lines fit beside the figures at this width, so they are a table: the page's own table width rule must not turn them into cards.
  await expect(main(page).locator('.kit-table-stack')).toHaveCount(1);
  await expect(main(page).locator('.kit-table-carded')).toHaveCount(0);
  await checkScreen(page, 'the owner’s expense approval');
  await btn(page, 'Approve and post').click();
  await btn(dialog(page), 'Approve and post').click();
  await said(page, 'Approved: the expense is posted');
  await open(page, cashUrl);
  await expect(h1(page)).toContainText(/\S+\/\S+/);
  await expect(btn(page, 'Post it')).toHaveCount(0);
});

test('every day: the bank’s statement is uploaded, read by the worker, and matched to the books', async ({ page }) => {
  await as(page, 'accounts');
  await open(page, '/accounts/bank');
  await btn(page, BANK).click();
  const csv = ['Date,Narration,Reference,Withdrawal,Deposit,Balance',
    `${dmy(day(10))},${NARRATION.in},,,"23,600.00","1,23,600.00"`,
    `${dmy(day(15))},${NARRATION.out},,"11,800.00",,"1,11,800.00"`].join('\r\n');
  await field(page, 'The bank’s file (CSV or Excel)').setInputFiles({ name: 'statement.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await field(page, 'Date column').fill('Date');
  await field(page, 'Narration column').fill('Narration');
  await field(page, 'Reference column (optional)').fill('Reference');
  await field(page, 'Withdrawal column').fill('Withdrawal');
  await field(page, 'Deposit column').fill('Deposit');
  await field(page, 'Balance column').fill('Balance');
  // The import waits for the upload's check; the box says when the file is in.
  await expect(main(page).getByText('Uploaded, and being checked.', { exact: false })).toBeVisible({ timeout: 45_000 });
  await btn(page, 'Import the statement').click();
  await said(page, 'Imported.');
  await expect(main(page)).toContainText('2 new lines');

  const lines = page.getByRole('table', { name: 'Statement lines' });
  const matched = (narration: string) => rowWith(lines, narration).getByRole('button', { name: /^Unmatch the / });
  await expect(async () => {
    await open(page, '/accounts/bank');
    await btn(page, BANK).click();
    await expect(matched(NARRATION.in)).toBeVisible({ timeout: 5_000 });
  }, 'the worker matches the deposit that names the customer').toPass({ timeout: 60_000 });
  await rowWith(lines, NARRATION.out).getByRole('button', { name: /^Match the withdrawal of / }).click();
  const panel = page.getByRole('region', { name: /^Match the withdrawal of / });
  await panel.getByRole('radio').first().check();
  await btn(panel, 'Match them').click();
  await expect(matched(NARRATION.out)).toBeVisible({ timeout: 20_000 });
  // The page puts the cursor on this heading and scrolls to it: a scan begun before that finds a button half under the top bar.
  await expect(page.getByRole('heading', { name: 'Statement lines', exact: true })).toBeFocused();
  // axe counts a button as too small while something covers it: the message at the foot, or the top bar after a scroll.
  await expect(page.locator('.kit-toast')).toHaveAttribute('data-empty', 'true', { timeout: 10_000 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await checkScreen(page, 'the bank statement, matched');
});

/** Shows a return for the month, through the month box. */
async function showReturn(page: Page, path: string): Promise<void> {
  await open(page, path);
  // The box fills with last month once the screen is up; typing before that is replaced (WebKit shows it as plain text).
  await expect(field(page, 'Month').first()).toHaveValue(/^\d{4}-\d{2}$/);
  await field(page, 'Month').first().fill(MONTH);
  await btn(page, 'Show').click();
  await expect(page).toHaveURL(new RegExp(`month=${MONTH}`));
}

test('month end: GSTR-1 shows the month’s invoices, and its portal file downloads with the same figures', async ({ page }) => {
  await as(page, 'accounts');
  await showReturn(page, '/accounts/gst/gstr1');
  const b2b = page.getByRole('table', { name: 'Table 4A: B2B invoices' });
  await expect(rowWith(b2b, sales[0].number)).toContainText('20,000.00');
  await expect(rowWith(b2b, sales[0].number)).toContainText(sales[0].gstin!);
  await checkScreen(page, 'GSTR-1');

  const download = page.waitForEvent('download');
  await btn(page, `Download the GSTR-1 file for ${SAID}`).click();
  const saved = await download;
  const file = JSON.parse(await readFile(await saved.path(), 'utf8')) as {
    gstin: string; fp: string;
    b2b: { ctin: string; inv: { inum: string; val: number; itms: { itm_det: Record<string, number> }[] }[] }[];
    b2cs: { pos: string; rt: number; txval: number; camt: number; samt: number; iamt: number }[];
    doc_issue: { doc_det_new: { docs: { from: string; to: string; totnum: number }[] }[] };
  };
  expect(saved.suggestedFilename()).toMatch(/\.json$/);
  expect(file.fp).toBe(`${MONTH.slice(5)}${MONTH.slice(0, 4)}`);
  expect(file.gstin).toMatch(/^27/);
  expect(file.b2b.map((c) => c.ctin)).toEqual([sales[0].gstin]);
  expect(file.b2b[0]!.inv).toMatchObject([{ inum: sales[0].number, val: 23600, itms: [{ itm_det: { rt: 18, txval: 20000, camt: 1800, samt: 1800, iamt: 0 } }] }]);
  expect(file.b2cs).toMatchObject([{ pos: '27', rt: 18, txval: 10000, camt: 900, samt: 900, iamt: 0 }]);
  expect(file.doc_issue.doc_det_new[0]!.docs.reduce((n, d) => n + d.totnum, 0)).toBe(2);
});

/** A GSTR-3B table's row, as its cells' text. */
const cellsOf = (page: Page, table: string, box: string) => rowWith(page.getByRole('table', { name: table, exact: true }), box).first().getByRole('cell').allInnerTexts();

test('month end: GSTR-3B from the same records, with a 4(B)(2) reversal', async ({ page }) => {
  await as(page, 'accounts');
  await showReturn(page, '/accounts/gst/gstr3b');
  const t31 = 'Table 3.1: outward supplies, and inward supplies under reverse charge';
  const t4 = 'Table 4: input credit';
  await expect.poll(async () => (await cellsOf(page, t31, '(a) Taxable outward supplies')).join(' ')).toContain(formatMoney('30000.00'));
  expect((await cellsOf(page, t31, '(a) Taxable outward supplies')).filter((c) => c === formatMoney('2700.00'))).toHaveLength(2);
  expect((await cellsOf(page, t4, '4(A)(5) All other credit')).filter((c) => c === formatMoney('900.00'))).toHaveLength(2);

  const adjust = page.getByRole('region', { name: `Add a reversal or reclaim for ${SAID}` });
  await field(adjust, 'Type').selectOption({ label: 'Reversal, 4(B)(2)' });
  await field(adjust, 'CGST').fill('90');
  await field(adjust, 'SGST').fill('90');
  await field(adjust, 'Reason').fill('E2E: credit reversed for the month');
  await btn(adjust, 'Add it').click();
  await said(page, `Added to ${SAID}.`);
  await expect.poll(async () => (await cellsOf(page, t4, '4(B)(2) Other reversals')).filter((c) => c === formatMoney('90.00')).length).toBe(2);
  expect((await cellsOf(page, t4, '4(C) Net credit')).filter((c) => c === formatMoney('810.00'))).toHaveLength(2);
  // 2,700 payable less 810 of credit, under each of CGST and SGST.
  await expect(page.getByRole('table', { name: 'Table 6.1: how the tax is paid' })).toContainText(formatMoney('1890.00'));
  await checkScreen(page, 'GSTR-3B with its reversal');
});

/** Fills and sends "Mark a return filed". */
async function markFiled(page: Page, ret: 'GSTR-1' | 'GSTR-3B', arn: string): Promise<void> {
  await open(page, '/accounts/gst/filings');
  const form = page.getByRole('region', { name: 'Mark a return filed' });
  // Its defaults arrive once the screen is up; a choice made before that goes back to them.
  await expect(field(form, 'Month')).toHaveValue(/^\d{4}-\d{2}$/);
  await field(form, 'Return').selectOption({ label: ret });
  await field(form, 'Month').fill(MONTH);
  await field(form, 'ARN').fill(arn);
  await field(form, 'Filed on').fill(today);
  await btn(form, 'Mark as filed').click();
}
const filedRow = (page: Page, ret: string) => rowWith(page.getByRole('table', { name: 'Returns marked filed' }), ret).filter({ hasText: SAID });

test('filed on the portal: GSTR-1 is marked filed; GSTR-3B waits for the tax to be paid, then is marked too', async ({ page }) => {
  await as(page, 'accounts');
  await markFiled(page, 'GSTR-1', `AA27${u}0001`);
  await said(page, `GSTR-1 for ${SAID} is marked filed.`);
  await expect(filedRow(page, 'GSTR-1')).toContainText('Filed');

  await markFiled(page, 'GSTR-3B', `AA27${u}0002`);
  await expect.poll(() => alerts(page)).toContain('The GST cash ledger doesn’t hold enough under every head. Record the GST payments first.');
  await expect(filedRow(page, 'GSTR-3B')).toHaveCount(0);
  await checkScreen(page, 'filing refused until the tax is paid');

  await open(page, '/accounts/gst/payments');
  const cpin = String(Date.now()).padStart(14, '2').slice(-14);
  await field(page, 'Date paid').fill(today);
  await field(page, 'CPIN').fill(cpin);
  await field(page, 'CIN').fill(`${cpin}HDFC`);
  await field(page, 'Bank account').selectOption({ label: BANK });
  await field(page, 'CGST paid').fill('1890');
  await field(page, 'SGST paid').fill('1890');
  await btn(page, 'Record the payment').click();
  await said(page, /^Payment \S+ is recorded\./);
  // On a laptop the payment's row is read whole: the date on one line, Cancel in view (RAD-277).
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 1366, height: 900 });
  await expect(page.locator('.kit-table td .kit-date').first()).toBeVisible();
  expect(await page.evaluate(() => ({
    broken: Array.from(document.querySelectorAll('.kit-table td .kit-date'), (d) => d.getClientRects().length).filter((n) => n > 1),
    swipes: Array.from(document.querySelectorAll('.kit-table-scroll'), (s) => s.scrollWidth - s.clientWidth).filter((more) => more > 1),
  }))).toEqual({ broken: [], swipes: [] });
  await page.setViewportSize(size);
  // On a small phone each of the cancel dialog's buttons reads on one line (RAD-277).
  const phone = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 700 });
  await page.getByRole('button', { name: /^Cancel payment/ }).first().click();
  for (const name of ['Keep the payment', 'Cancel the payment']) {
    expect(await dialog(page).getByRole('button', { name, exact: true }).evaluate((b) => {
      const words = document.createRange();
      words.selectNodeContents(b);
      return words.getClientRects().length;
    }), name).toBe(1);
  }
  await dialog(page).getByRole('button', { name: 'Keep the payment' }).click();
  await page.setViewportSize(phone);

  await markFiled(page, 'GSTR-3B', `AA27${u}0002`);
  await said(page, `GSTR-3B for ${SAID} is marked filed.`);
  await expect(filedRow(page, 'GSTR-3B')).toContainText('Filed');
  await checkScreen(page, 'both returns filed');
});

test('the filed month refuses posting a new expense dated in it, in words', async ({ page, browser, baseURL }) => {
  await as(page, 'accounts');
  await draftExpense(page, { supplier: true, number: `LATE/${u}`, date: day(20), paid: 'On credit to the supplier', total: '1180', taxable: '1000', rate: '18', tax: '90' });
  // A draft enters no books, so it saves; posting it is what the filed month refuses.
  await saveExpense(page);
  const id = new URL(page.url()).pathname.split('/').pop()!;
  await postExpense(page);
  await expect.poll(() => alerts(page)).toContain(MONTH_FILED);
  await checkScreen(page, 'an expense refused in the filed month');
  expect(await api(browser, baseURL!, 'accounts', 'get', `/expenses/${id}`)).toMatchObject({ status: 'draft', number: null });
});

test('the books are locked through the month, and an entry dated in it is refused in words', async ({ page, browser, baseURL }) => {
  await as(page, 'accounts');
  await open(page, '/accounts/period');
  const forward = page.getByRole('region', { name: 'Lock the books forward' });
  await field(forward, 'Lock through').fill(LAST);
  await field(forward, 'Reason').fill('E2E: the month is filed and closed');
  await btn(forward, 'Lock the books').click();
  await dialog(page).getByRole('button', { name: 'Lock the books' }).click();
  await said(page, `The books are locked through ${formatDate(LAST)}`);
  await expect(main(page)).toContainText(formatDate(LAST));
  await checkScreen(page, 'the period lock');

  // This customer's only: other journeys record payments while this one runs.
  const count = async () => (await api<{ items: unknown[] }>(browser, baseURL!, 'accounts', 'get', `/payments?input=${enc({ filter: { partyId: sales[1].partyId }, limit: 100 })}`)).items.length;
  const before = await count();
  await recordMoney(page, 'receipt', sales[1].buyer, day(25), '100');
  await btn(page, 'Record it').click();
  await expect.poll(() => alerts(page)).toContain(PERIOD_LOCKED);
  await expect(main(page)).not.toContainText(/Receipt \S+ recorded\./);
  await checkScreen(page, 'a receipt refused in the locked month');
  expect(await count(), 'nothing was recorded').toBe(before);
});
