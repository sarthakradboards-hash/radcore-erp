// RAD-211, in a real browser: the owner summary shows every tile and its numbers are the reports' own; a seller whose role sees
// only their own records gets none of the others' figures and no costs; a stores role without cost:read sees quantities only.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSession, changePerson, seedOwnScope, seedPerson, seedRole, type Person } from './people.ts';
import { seedMonthSales } from './seed-month.ts';

// Serial, and slow: each test ends with the books check, which reads the invoices this file posts.
test.describe.configure({ mode: 'serial', timeout: 180_000 });

const R = randomUUID().slice(0, 6).toUpperCase();
const enc = (o: unknown) => encodeURIComponent(JSON.stringify(o));
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const monthStart = `${today.slice(0, 7)}-01`;
/** A figure as digits, minus and a point: "₹1,20,000.50" → "120000.50". */
const num = (s: string | null) => (s ?? '').replace(/[^0-9.-]/g, '');
let owner: Person;
let seller: Person;
let stores: Person;
let hr: Person;
let books: Person;

async function signedIn(page: Page, baseURL: string, who: Person): Promise<void> {
  const a = await apiSession(baseURL, who.email);
  await changePerson(page, (await a.storageState()).cookies);
  await a.dispose();
}
// Costs show only to a request that says it comes from a page (sec-fetch-site), as the browser's do.
async function get<T>(api: APIRequestContext, path: string, input: unknown): Promise<T> {
  const res = await api.get(`/api${path}?input=${enc(input)}`, { headers: { 'sec-fetch-site': 'same-origin' } });
  expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}
const tile = (page: Page, label: string) => page.locator('.dash-kpi').filter({ has: page.getByText(label, { exact: true }) });
const figure = (page: Page, label: string) => tile(page, label).locator('.dash-kpi-value');
// A sales tile's figure is net of credit notes; the link under it is the invoiced amount, which the invoice list adds up to.
const invoiced = (label: string) => (page: Page) => tile(page, label).getByRole('link', { name: /^Invoiced / });

test.beforeAll(async ({ baseURL }) => {
  await seedRole('dash_owner', 'E2E dashboards, owner', ['session:read', 'reports:read', 'payments:read', 'payments:write', 'cost:read', 'locations:read',
    'stock:read', 'money_accounts:read', 'jobs:read', 'jobs:reports', 'sales:read', 'sales:dashboard', 'employees:read', 'gst:returns', 'journal:read', 'leads:read']);
  await seedRole('dash_seller', 'E2E dashboards, own sales', ['session:read', 'sales:read', 'sales:dashboard']);
  await seedOwnScope('dash_seller', 'sales:read');
  await seedRole('dash_hr', 'E2E dashboards, HR with pay', ['session:read', 'employees:read', 'pay:read']);
  await seedRole('dash_stores', 'E2E dashboards, stores without costs', ['session:read', 'reports:read', 'stock:read', 'locations:read']);
  await seedRole('dash_books', 'E2E dashboards, books without the journal', ['session:read', 'reports:read', 'money_accounts:read']);
  hr = await seedPerson('dash_hr', { name: `E2E Dash HR ${R}` });
  books = await seedPerson('dash_books', { name: `E2E Dash Books ${R}` });
  [owner, seller, stores] = [await seedPerson('dash_owner', { name: `E2E Dash Owner ${R}` }), await seedPerson('dash_seller', { name: `E2E Dash Seller ${R}` }),
    await seedPerson('dash_stores', { name: `E2E Dash Stores ${R}` })];
  const [sale] = await seedMonthSales(today, ['20000', '10000'], R);
  const api = await apiSession(baseURL!, owner.email);
  try {
    const { items } = await get<{ items: { id: string }[] }>(api, '/money-accounts', {});
    const res = await api.post('/api/payments', { data: { kind: 'receipt', partyId: sale.partyId, businessDate: today, amount: '1000.00', accountId: items[0]!.id },
      headers: { 'idempotency-key': randomUUID() } });
    expect(res.status(), await res.text()).toBe(200);
  } finally {
    await api.dispose();
  }
});

test('the owner sees every tile, and each is the report’s own figure', async ({ page, baseURL }) => {
  await signedIn(page, baseURL!, owner);
  const api = await apiSession(baseURL!, owner.email);
  try {
    await page.goto('/dashboard');
    for (const label of ['Income', 'Collections', 'To collect', 'To pay', 'Stock value', 'Cash and bank', 'Open service jobs', 'Service revenue', 'Sales today', 'New leads today']) {
      await expect(tile(page, label), label).toBeVisible();
    }
    const pl = await get<{ totals: { income: string } }>(api, '/reports/profit-and-loss', { from: monthStart, to: today });
    const receipts = await get<{ total: string }>(api, '/payments/receipt-totals', { dates: { from: monthStart, to: today } });
    const owed = await get<{ totals: { balance: string } }>(api, '/reports/ageing', { filter: { side: 'receivable' }, limit: 1 });
    await expect.poll(async () => num(await figure(page, 'Income').textContent()), { timeout: 15_000 }).toBe(num(pl.totals.income));
    await expect(figure(page, 'New leads today')).toHaveText(/^\d+$/);
    await expect.poll(async () => num(await figure(page, 'Collections').textContent())).toBe(num(receipts.total));
    expect(Number(receipts.total)).toBeGreaterThanOrEqual(1000);
    await expect.poll(async () => num(await figure(page, 'To collect').textContent())).toBe(num(owed.totals.balance));
    // The chart has its table: the month's collections, for a screen reader.
    await expect(page.getByRole('table', { name: 'Collections by month' })).toBeAttached();
    // The financial year (April to March) is another read of the same reports.
    await page.getByLabel('Period').selectOption('fy');
    const fyStart = `${Number(today.slice(5, 7)) >= 4 ? today.slice(0, 4) : Number(today.slice(0, 4)) - 1}-04-01`;
    const fy = await get<{ totals: { income: string } }>(api, '/reports/profit-and-loss', { from: fyStart, to: today });
    await expect.poll(async () => num(await figure(page, 'Income').textContent())).toBe(num(fy.totals.income));
    await expectAccessible(page);
  } finally {
    await api.dispose();
  }
});

test('the sales dashboard is the invoice list’s own sums, and a seller sees only their own', async ({ page, baseURL }) => {
  await signedIn(page, baseURL!, owner);
  const api = await apiSession(baseURL!, owner.email);
  const seen = await get<{ total: string; credited: string; count: number }>(api, '/sales/dashboard', { dates: { from: monthStart, to: today } });
  await api.dispose();
  expect(seen.count).toBeGreaterThanOrEqual(2);
  await page.goto('/dashboard/sales');
  const month = new Intl.DateTimeFormat('en-IN', { month: 'short', timeZone: 'UTC' }).format(new Date(`${monthStart}T00:00:00Z`));
  await expect.poll(async () => num(await invoiced(`Sales, ${month}`)(page).textContent())).toBe(num(seen.total));
  await expect(page.getByRole('table', { name: 'Invoices by payment status' })).toBeAttached();
  await expect(page.getByText('Stock value')).toHaveCount(0);

  // The seller's role sees only the invoices they own: none of the month's, so none of its money.
  await signedIn(page, baseURL!, seller);
  await page.goto('/dashboard/sales');
  await expect(figure(page, `Sales, ${month}`)).toHaveText(/0\.00$/);
  await expect(page.getByText(/0 invoices/).first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'Accounts' })).toHaveCount(0);
  // The owner summary has one card for them, today's sales at their own scope (D-044), and no period to choose.
  await page.goto('/dashboard');
  await expect(page.locator('.dash-kpi')).toHaveCount(1);
  await expect(figure(page, 'Sales today')).toHaveText(/0\.00$/);
  await expect(page.getByLabel('Period')).toHaveCount(0);
  await page.goto('/dashboard/stores');
  await expect(page.getByText('Your role cannot see this page.')).toBeVisible();
  for (const label of ['Income', 'Stock value', 'Collections']) await expect(page.getByText(label, { exact: true })).toHaveCount(0);
});

test('a stores role without cost:read sees quantities and no stock value', async ({ page, baseURL }) => {
  await signedIn(page, baseURL!, stores);
  await page.goto('/dashboard/stores');
  await expect(page.getByRole('heading', { name: 'On hand' })).toBeVisible();
  await expect(page.getByText('Stock value')).toHaveCount(0);
  await expect(page.getByRole('table', { name: 'Stock value by place' })).toHaveCount(0);
  await expectAccessible(page);
});

test('the accounts and stores dashboards open for the owner, each with a figure equal to its report', async ({ page, baseURL }) => {
  await signedIn(page, baseURL!, owner);
  const api = await apiSession(baseURL!, owner.email);
  try {
    const month = new Intl.DateTimeFormat('en-IN', { month: 'short', timeZone: 'UTC' }).format(new Date(`${monthStart}T00:00:00Z`));
    const pl = await get<{ totals: { income: string } }>(api, '/reports/profit-and-loss', { from: monthStart, to: today });
    await page.goto('/dashboard/accounts');
    await expect.poll(async () => num(await figure(page, `Income, ${month}`).textContent())).toBe(num(pl.totals.income));
    await expect(tile(page, 'Cash and bank')).toBeVisible();
    await expect(page.getByRole('table', { name: 'Ageing' })).toBeAttached();

    const stock = await get<{ totals: { value: string } }>(api, '/reports/stock-valuation', { limit: 1, filter: {} });
    await page.goto('/dashboard/stores');
    await expect.poll(async () => num(await figure(page, 'Stock value').textContent())).toBe(num(stock.totals.value));
    await expect(page.getByRole('table', { name: 'Stock value by place' })).toBeAttached();
    await expect(page.getByRole('heading', { name: 'On hand' })).toBeVisible();
  } finally {
    await api.dispose();
  }
});

test('HR shows headcount as the employee list has it, and pay totals only with pay:read', async ({ page, baseURL }) => {
  const api = await apiSession(baseURL!, hr.email);
  let active = 0;
  try {
    for (let after: string | undefined; ;) {
      const p = await get<{ items: unknown[]; next: string | null }>(api, '/hr/employees', { filter: { status: 'active' }, limit: 200, ...(after === undefined ? {} : { after }) });
      active += p.items.length;
      if (p.next === null) break;
      after = p.next;
    }
  } finally {
    await api.dispose();
  }
  await signedIn(page, baseURL!, hr);
  await page.goto('/dashboard/hr');
  await expect.poll(async () => num(await figure(page, 'Headcount').textContent())).toBe(String(active));
  await expect(tile(page, 'Latest payroll')).toBeVisible();

  // The owner role of this file holds no pay:read: the headcount is there, the pay tile is not drawn.
  await signedIn(page, baseURL!, owner);
  await page.goto('/dashboard/hr');
  await expect(tile(page, 'Headcount')).toBeVisible();
  await expect(page.getByText('Latest payroll')).toHaveCount(0);
  await expect(page.getByText('Payroll by month')).toHaveCount(0);
});

test('no dashboard scrolls sideways at 320 px, with the longest period chosen', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  for (const [who, paths] of [[owner, ['/dashboard', '/dashboard/sales', '/dashboard/accounts', '/dashboard/stores']], [hr, ['/dashboard/hr']]] as const) {
    await signedIn(page, baseURL!, who);
    for (const path of paths) {
      await page.goto(path);
      if (path === '/dashboard') await page.getByLabel('Period').selectOption({ index: 2 });
      await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
      await page.waitForLoadState('networkidle');
      expect(await wide(), path).toBeLessThanOrEqual(0);
    }
  }
});

// RAD-278: a card as wide as the screen draws its chart longer, not taller.
test('no chart grows tall on a wide screen', async ({ page, baseURL }) => {
  await signedIn(page, baseURL!, owner);
  for (const width of [1366, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    for (const path of ['/dashboard', '/dashboard/sales', '/dashboard/accounts', '/dashboard/stores']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
      await page.waitForLoadState('networkidle');
      const tall = await page.locator('.dash-chart svg').evaluateAll((all) => all.map((s) => s.getBoundingClientRect().height).filter((h) => h > 400));
      expect(tall, `${path} at ${width}`).toEqual([]);
    }
  }
});

// RAD-262: each linked figure against the list it opens.
/** Every page of the list on screen. */
async function everyPage(page: Page): Promise<void> {
  const more = page.getByRole('button', { name: 'Show more', exact: true });
  await page.waitForLoadState('networkidle');
  while (await more.isVisible()) {
    await more.click();
    await page.waitForLoadState('networkidle');
  }
}
const sumOf = async (cells: Locator) => (await cells.allTextContents()).reduce((s, c) => s + Number(num(c)), 0).toFixed(2);
/** The list's own total under a column, all its pages read. */
async function foot(page: Page, column: string): Promise<string> {
  await everyPage(page);
  const i = (await page.locator('thead th').allTextContents()).findIndex((h) => h.startsWith(column));
  return (await page.locator('tfoot').count()) === 0 ? '0' : num(await page.locator('tfoot td').nth(i).textContent());
}
const rowsOf = (table: string) => async (page: Page) => {
  await everyPage(page);
  return String(await page.getByRole('table', { name: table, exact: true }).locator('tr[data-row]').count());
};
const after = (term: string) => async (page: Page) => num(await page.locator(`dt:text-is("${term}") + dd`).textContent());
const total = (table: string) => async (page: Page) => num(await page.getByRole('table', { name: table, exact: true }).locator('tfoot td').last().textContent());
const valuation = async (page: Page) => num(await page.locator('p', { hasText: 'Value of the stock listed' }).locator('strong').textContent());
/** Clicks the figure and reads the list behind it: both again if another journey posted in between. */
async function opens(page: Page, dashboard: string, link: (page: Page) => Locator, listed: (page: Page) => Promise<string>): Promise<void> {
  await expect(async () => {
    await page.goto(dashboard);
    await page.waitForLoadState('networkidle');
    const a = link(page);
    const said = Number(num(await a.textContent({ timeout: 5_000 })));
    const href = await a.getAttribute('href');
    await a.click();
    await expect(page).toHaveURL((u) => u.pathname === href!.split('?')[0]);
    await page.waitForLoadState('networkidle');
    expect(Number(await listed(page)), `${dashboard} → ${href}`).toBe(said);
  }).toPass({ timeout: 45_000 });
}
const linked = (label: string) => (page: Page) => figure(page, label).getByRole('link');

test('each linked figure opens a list that adds up to it', async ({ page, baseURL }) => {
  test.setTimeout(600_000);
  await signedIn(page, baseURL!, owner);
  const month = new Intl.DateTimeFormat('en-IN', { month: 'short', timeZone: 'UTC' }).format(new Date(`${monthStart}T00:00:00Z`));
  // A link is named with its card's label, and its focus ring shows on the accent card.
  await page.goto('/dashboard');
  const income = linked('Income')(page);
  await expect(income).toHaveAccessibleName(/^Income .*[0-9]/);
  await income.focus();
  const [ring, ink] = await income.evaluate((e) => [getComputedStyle(e).outlineColor, getComputedStyle(e.closest('.dash-kpi')!).color]);
  expect(ring).toBe(ink);

  // The list reads its choices from the address alone: a plain address, as the menu link gives, shows everything.
  await linked('Collections')(page).click();
  const receipt = page.getByRole('button', { name: 'Receipt', exact: true });
  const fromBox = page.getByRole('search').locator('input[type="date"]').first();
  await expect(receipt).toHaveAttribute('aria-pressed', 'true');
  await expect(fromBox).toHaveValue(monthStart);
  await page.evaluate(() => window.history.replaceState(null, '', window.location.pathname));
  await expect(receipt).toHaveAttribute('aria-pressed', 'false');
  await expect(fromBox).toHaveValue('');

  await opens(page, '/dashboard', linked('Income'), total('Income'));
  await opens(page, '/dashboard', invoiced('Sales today'), (p) => foot(p, 'Invoice total'));
  await opens(page, '/dashboard', linked('Collections'), (p) => foot(p, 'Amount'));
  await opens(page, '/dashboard', linked('To collect'), after('Balance'));
  await opens(page, '/dashboard', linked('To pay'), after('Owed'));
  await opens(page, '/dashboard', linked('Stock value'), valuation);
  await opens(page, '/dashboard', linked('Open service jobs'), rowsOf('Jobs'));
  await opens(page, '/dashboard/sales', invoiced(`Sales, ${month}`), (p) => foot(p, 'Invoice total'));
  await opens(page, '/dashboard/sales', invoiced('Sales, last 6 months'), (p) => foot(p, 'Invoice total'));
  await opens(page, '/dashboard/sales', linked('Draft invoices'), rowsOf('Invoices'));
  await opens(page, '/dashboard/sales', (p) => tile(p, 'Draft invoices').getByRole('link', { name: /draft deliver/ }), rowsOf('Deliveries'));
  await opens(page, '/dashboard/accounts', linked(`Income, ${month}`), total('Income'));
  await opens(page, '/dashboard/accounts', linked('To collect'), after('Balance'));
  await opens(page, '/dashboard/accounts', (p) => tile(p, 'Cash and bank').getByRole('link').first(), after('Closing balance'));
  await opens(page, '/dashboard/accounts', linked(`GST to pay in cash, ${month}`),
    async (p) => sumOf(p.getByRole('table', { name: /^Table 6\.1/ }).locator('tbody td:last-child')));
  await opens(page, '/dashboard/stores', linked('Stock value'), valuation);
  await opens(page, '/dashboard/hr', linked('Headcount'), rowsOf('Employees'));
  await opens(page, '/workshop/dashboard', linked('Open jobs'), rowsOf('Jobs'));
  await opens(page, '/workshop/dashboard', linked('Overdue jobs'), rowsOf('Jobs'));
  await opens(page, '/workshop/dashboard', linked('Estimates to prepare'), rowsOf('Jobs'));

  // Figures whose list the person may not read stay plain text: a ledger needs journal:read.
  await signedIn(page, baseURL!, books);
  await page.goto('/dashboard/accounts');
  await expect(tile(page, 'Cash and bank').locator('li').first()).toBeVisible();
  await expect(tile(page, 'Cash and bank').getByRole('link')).toHaveCount(0);
});
