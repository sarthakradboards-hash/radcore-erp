// RAD-277: on a phone no list hides an amount, a status or a button off the side, sticks out of its card or breaks a
// word in two. Measured, at 320, 360 and 768 px.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

const LISTS = [
  '/accounts/agents', '/accounts/bank', '/accounts/bank/reconciliation', '/accounts/collect', '/accounts/to-pay', '/accounts/expense-categories', '/approvals', '/accounts/expenses', '/accounts/gst/filings',
  '/accounts/gst/payments', '/accounts/journal', '/accounts/journal/approvals', '/accounts/payments', '/accounts/payments/approvals', '/accounts/expenses/approvals', '/accounts/period/approvals', '/accounts/transfers',
  '/accounts/vyapar/documents', '/accounts/vyapar/opening', '/admin/locations', '/admin/price-approvals', '/admin/price-lists',
  '/admin/discount-limits', '/admin/number-series', '/admin/po-limits', '/admin/settings',
  '/admin/users', '/crm/leads', '/crm/lists', '/crm/sources', '/hr/hiring', '/hr/leave', '/hr/payroll', '/hr/payroll-payments',
  '/purchases/approvals', '/purchases/shipments', '/purchases/bills', '/purchases/bills/approvals', '/purchases/receipts', '/sales/approvals',
  '/sales/online-orders', '/sales/quick-bill', '/sales/test-rides', '/service/my-jobs', '/service/technicians',
  '/accounts/tds', '/accounts/vyapar/compare', '/admin/gst-rates', '/admin/items', '/admin/parties', '/admin/rcm-rules', '/admin/roles',
  '/crm/campaigns', '/hr/attendance', '/hr/employees', '/purchases/orders', '/purchases/returns', '/sales/bookings',
  '/sales/credit-notes', '/sales/deliveries', '/sales/delivery-returns', '/sales/invoices', '/sales/orders', '/sales/quotes',
  '/stock/adjustments', '/stock/counts', '/stock/job-work', '/stock/transfers', '/tasks/my-work', '/workshop/counter',
  '/workshop/jobs', '/workshop/register',
  '/accounts/gst/filings/approvals', '/accounts/tds/rates', '/admin/audit', '/admin/integrations', '/admin/sessions',
  '/admin/whatsapp', '/admin/workshop', '/admin/workshop/parts', '/crm/ad-spend', '/crm/set-aside', '/hr/holidays',
  '/hr/leave-types', '/hr/statutory',
  '/stock/job-work/receipts', '/stock/on-hand', '/stock/online-items', '/stock/units', '/tasks/assets', '/tasks/routines',
];

/** What a card gets wrong: a word broken in two because its cell is too narrow, or something past the card's edge. */
function faults(): string[] {
  const found: string[] = [];
  for (const scroll of document.querySelectorAll('.kit-table-cards .kit-table-scroll, .kit-table-stack .kit-table-scroll')) {
    if (scroll.scrollWidth > scroll.clientWidth) found.push(`swipes ${scroll.scrollWidth - scroll.clientWidth}px`);
    for (const row of scroll.querySelectorAll('tbody tr')) {
      const edge = row.getBoundingClientRect().right + 1;
      for (const el of row.querySelectorAll('*')) {
        const box = el.getBoundingClientRect();
        if (box.width > 1 && box.right > edge) found.push(`past the card: ${el.textContent}`);
      }
      const texts = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      for (let node = texts.nextNode(); node !== null; node = texts.nextNode()) {
        if (node.parentElement?.closest('.visually-hidden, option') !== null) continue;
        // An email address has nowhere better to break, so it isn't counted.
        for (const word of (node.textContent ?? '').matchAll(/[^\s/-]+/g)) {
          const range = document.createRange();
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          const parts = [...range.getClientRects()];
          // Nor has a word longer than the whole card holds inside its padding, such as a name typed without spaces. The
          // cell's own column doesn't count: one too narrow is still a fault.
          const sides = (e: Element) => parseFloat(getComputedStyle(e).paddingLeft) + parseFloat(getComputedStyle(e).paddingRight);
          const button = node.parentElement!.closest('button'); // its own padding and border leave a word less room
          const room = row.clientWidth - sides(row) - sides(node.parentElement!.closest('td, th')!) - (button === null ? 0 : sides(button) + 2);
          // Judged on the whole run the word sits in, hyphens included: Firefox can't break a long name at them, so its last
          // part breaks however short it is (auditor-web on #1141).
          const text = node.textContent ?? '';
          const run = document.createRange();
          run.setStart(node, word.index - /[^\s/]*$/.exec(text.slice(0, word.index))![0].length);
          run.setEnd(node, word.index + /^[^\s/]*/.exec(text.slice(word.index))![0].length);
          const tooLong = [...run.getClientRects()].reduce((sum, r) => sum + r.width, 0) > room;
          if (!word[0].includes('@') && !tooLong && new Set(parts.map((r) => Math.round(r.top))).size > 1) found.push(`broken: ${word[0]}`);
        }
      }
    }
  }
  // Off the main list a card has no heading: every value but the first, and every total, says which column it is.
  for (const cell of document.querySelectorAll('.kit-table-cards:not(.kit-table-main) :is(tbody, tfoot) td')) {
    if (cell.getClientRects().length === 0 || cell.textContent === '') continue;
    if (cell.matches('.kit-pick, .kit-pick + td, tfoot td:nth-child(2), [colspan], [data-label=""]') || cell.querySelector(':scope > :is(.kit-badge, button, a.kit-button, .kit-actions)') !== null) continue;
    if (getComputedStyle(cell, '::before').content === 'none') found.push(`no column name: ${cell.textContent}`);
  }
  return [...new Set(found)];
}

// Lists the seed may leave with no rows: run alone, this file finds them empty. Any other list coming up empty is a list
// that stopped being measured, and fails.
const MAY_BE_EMPTY = new Set(`accounts/agents accounts/bank accounts/bank/reconciliation accounts/collect accounts/to-pay accounts/expense-categories accounts/expenses accounts/expenses/approvals
accounts/gst/filings accounts/gst/filings/approvals accounts/gst/payments accounts/journal accounts/journal/approvals accounts/payments accounts/payments/approvals accounts/period/approvals
accounts/tds accounts/transfers accounts/vyapar/compare accounts/vyapar/documents accounts/vyapar/opening admin/gst-rates admin/locations admin/price-approvals
admin/price-lists admin/whatsapp admin/workshop admin/workshop/parts approvals crm/campaigns crm/leads crm/set-aside hr/attendance hr/employees hr/hiring
hr/holidays hr/leave hr/payroll hr/payroll-payments purchases/approvals purchases/bills purchases/bills/approvals purchases/orders purchases/receipts
purchases/returns purchases/shipments sales/approvals sales/bookings sales/credit-notes sales/deliveries sales/delivery-returns sales/invoices sales/online-orders sales/orders
sales/quick-bill sales/quotes sales/test-rides service/my-jobs service/technicians stock/adjustments stock/counts stock/job-work stock/job-work/receipts
stock/on-hand stock/online-items stock/transfers stock/units tasks/assets tasks/my-work tasks/routines workshop/counter workshop/jobs workshop/register`.split(/\s+/).map((path) => `/${path}`));

/** The grey rows of a list still loading are not its cards yet. A hidden tab's list isn't asked for, so it stays grey. */
const loaded = (page: Page, path: string) => expect(page.locator('.kit-skeleton-row:visible'), `${path} is still loading`).toHaveCount(0);

for (const width of [320, 360, 768]) {
  test(`every list fits a ${width} px screen`, async ({ page }) => {
    test.setTimeout(300_000);
    await page.setViewportSize({ width, height: 800 });
    const wrong: string[] = [];
    const empty: string[] = [];
    for (const path of LISTS) {
      await page.goto(path);
      await page.locator('h1').first().waitFor();
      await page.waitForLoadState('networkidle');
      await loaded(page, path);
      wrong.push(...(await page.evaluate(faults)).map((f) => `${path}: ${f}`));
      if ((await page.locator('.kit-table tbody tr:not(:has(.kit-empty))').count()) === 0) empty.push(path);
    }
    // A list with no seeded rows was opened but not measured: say which, so nobody takes it as checked.
    console.log(`no rows at ${width}: ${empty.join(' ')}`);
    expect(wrong).toEqual([]);
    expect(empty.filter((path) => !MAY_BE_EMPTY.has(path))).toEqual([]);
    // Seeded rows are really there, so the measure above is not of empty tables.
    await page.goto('/admin/users');
    await expect(page.getByRole('row').nth(1)).toBeVisible();
  });
}

// Two record pages with their own tables, filled with made-up rows faked in the browser: no seeded record has them.
const ID = '00000000-0000-4000-8000-000000000277';
const openDoc = { id: ID, type: 'invoice', partyId: ID, partyName: 'Made-up Ravi', number: 'VY-277', date: '2026-02-15', dueDate: null,
  amount: '1180.00', settled: '0.00', open: '1180.00', placeOfSupply: '29',
  lines: [{ id: ID, gstRate: '18', taxable: '1000.00', tax: '180.00', left: { taxable: '1000.00', tax: '180.00' } }] };
const statement = { party: { id: ID, name: 'Made-up Ravi', creditDays: 30 }, opening: '0.00', closing: '1180.00',
  lines: [{ businessDate: '2026-02-15', entryNumber: 'JV/26-27/0000277', documentNumber: 'INV/26-27/0000277', kind: 'invoice', sourceTable: 'sales_invoices',
    sourceId: ID, debit: '1180.00', credit: '0.00', balance: '1180.00' }],
  openBills: [{ table: 'sales_invoices', id: ID, entryNumber: 'JV/26-27/0000277', documentNumber: 'INV/26-27/0000277', date: '2026-02-15', due: '2026-03-17',
    amount: '1180.00', paid: '0.00', open: '1180.00', overdue: true }],
  toCollect: { outstanding: '1180.00', overdue: '1180.00', oldestDue: '2026-03-17', notOnABill: '0.00' } };

test('a Vyapar document and a party statement show their rows as named cards at 320 px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.route(`**/api/opening/documents/invoice/${ID}`, (r) => r.fulfill({ json: openDoc }));
  await page.route(`**/api/parties/${ID}/statement*`, (r) => r.fulfill({ json: statement }));
  await page.route(`**/api/parties/${ID}/reminders*`, (r) => r.fulfill({ json: { items: [], next: null } }));
  for (const [path, value] of [[`/accounts/vyapar/documents/invoice/${ID}`, 'Taxable'], [`/accounts/collect/${ID}`, 'Debit'], [`/accounts/collect/${ID}`, 'Paid']] as const) {
    await page.goto(path);
    const cell = page.locator(`.kit-table-stack tbody td[data-label*="${value}"]`).filter({ hasText: /\d/ }).first();
    await expect(cell).toBeVisible();
    expect(await cell.evaluate((td) => getComputedStyle(td, '::before').content)).toContain(value);
    expect(await page.evaluate(faults)).toEqual([]);
  }
});

// The reports are read on a phone too: cards, as the lists are, never a table to swipe.
const REPORTS = ['trial-balance', 'profit-and-loss', 'balance-sheet', 'hsn-summary', 'stock-valuation', 'day-book', 'profit', 'sales', 'ageing',
  'purchase-register']
  .map((name) => `/accounts/reports/${name}`).concat('/accounts/gst/gstr1', '/accounts/gst/gstr3b');

test('no report swipes sideways at 320 px', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 320, height: 800 });
  const wrong: string[] = [];
  for (const path of REPORTS) {
    await page.goto(path);
    await page.locator('h1').first().waitFor();
    await page.waitForLoadState('networkidle');
    await loaded(page, path);
    await expect(page.locator('#main .kit-table-scroll').first(), `${path} shows no table`).toBeVisible();
    wrong.push(...(await page.evaluate(faults)).map((f) => `${path}: ${f}`));
  }
  expect(wrong).toEqual([]);
});

// An entry's later lines are cards of their own on a phone: each still says which entry it is. A table says it once.
test('a day-book entry’s second line names its entry on a card, and not in the table', async ({ page }) => {
  const line = (accountName: string, debit: string, credit: string) => ({ accountId: ID, accountName, partyId: null, debit, credit });
  await page.route('**/api/reports/day-book*', (r) => r.fulfill({ json: { next: null, totals: { debit: '100.00', credit: '100.00' },
    items: [{ entryId: ID, entryNumber: 'JV/26-27/0000278', kind: 'manual', businessDate: '2026-02-15', source: { table: 'journal_vouchers', id: ID },
      reversesEntryId: null, lines: [line('Rent', '100.00', '0.00'), line('Cash', '0.00', '100.00')] }] } }));
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/accounts/reports/day-book');
  const named = page.locator('#main tbody tr').getByRole('link', { name: 'JV/26-27/0000278' });
  await expect(named.filter({ visible: true })).toHaveCount(2);
  await page.setViewportSize({ width: 1366, height: 800 });
  await expect(named.filter({ visible: true })).toHaveCount(1);
});

// The longest values a real book would hold: every amount the server sends on these lists becomes twelve lakh.
const longest = (value: unknown): unknown =>
  typeof value === 'string' ? value.replace(/^(-?)\d+\.\d{2}$/, '$11234567.89')
    : Array.isArray(value) ? value.map(longest)
    : value !== null && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, longest(v)])) : value;

for (const width of [320, 360]) {
  test(`long amounts and numbers stay inside their cards at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.route('**/api/**', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch();
      if (!response.headers()['content-type']?.includes('json')) return route.fulfill({ response });
      return route.fulfill({ response, json: longest(await response.json()) });
    });
    const wrong: string[] = [];
    for (const path of ['/accounts/collect', '/accounts/to-pay', '/accounts/journal', '/accounts/transfers', '/accounts/gst/payments']) {
      await page.goto(path);
      await page.locator('h1').first().waitFor();
      await page.waitForLoadState('networkidle');
      await loaded(page, path);
      wrong.push(...(await page.evaluate(faults)).map((f) => `${path}: ${f}`));
    }
    expect(wrong).toEqual([]);
  });
}

// The supplier's page draws its own cards (to-pay.css): made-up bills of twelve lakh, faked in the browser.
const money = '1234567.89';
const supplier = { party: { id: ID, name: 'Made-up Ravi', creditDays: 30 }, outstanding: money, overdue: money, dueThisWeek: money, oldestDue: '2026-03-17', notOnABill: money, advances: money,
  bills: [{ table: 'purchase_bills', id: ID, entryNumber: 'JV/26-27/0000277', number: 'BILL/26-27/0000277', date: '2026-02-15', due: '2026-03-17', overdue: true,
    amount: money, paid: money, open: money }], credits: [], applied: [] };

for (const width of [320, 360]) {
  test(`a supplier's open bills fit a ${width} px screen`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.route(`**/api/to-pay/${ID}`, (r) => r.fulfill({ json: supplier }));
    await page.goto(`/accounts/to-pay/${ID}`);
    const bills = page.locator('.to-pay-bills');
    await expect(bills.getByRole('link', { name: 'BILL/26-27/0000277' })).toBeVisible();
    expect(await bills.evaluate((table) => {
      const box = table.closest('.kit-table-scroll')!;
      return box.scrollWidth - box.clientWidth;
    })).toBeLessThanOrEqual(0);
  });
}

// A tablet: the table is narrow enough for cards while the screen is not a phone, so the line must still say what is overdue.
test('the To pay list still says what is overdue at 800 px', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 });
  const figures = { outstanding: '1234567.89', overdue: '7654321.09', dueThisWeek: '1.00', oldestDue: '2026-03-17', notOnABill: '0.00', advances: '0.00' };
  await page.route(/\/api\/to-pay(\?|$)/, (r) => r.fulfill({ json: { items: [{ partyId: ID, name: 'Made-up Ravi', ...figures }], next: null, totals: figures } }));
  await page.goto('/accounts/to-pay');
  await expect(page.locator('.to-pay tbody tr').getByText('76,54,321.09').filter({ visible: true }).first()).toBeVisible();
});

test('a list drawn as cards still says it is a table', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/admin/users');
  await expect(page.locator('.kit-table-cards [role="table"] [role="row"] [role="cell"]').nth(1)).toBeVisible();
});

/** Every drawn cell of a card is paired, by its column number, with the heading of the same name. */
async function headingsMatch(page: Page, value: string) {
  const cells = page.locator('tbody [role="cell"][data-label]:visible');
  await expect(cells.filter({ hasText: value }).first()).toBeVisible();
  for (const cell of await cells.all()) {
    const column = await cell.getAttribute('aria-colindex');
    await expect(page.locator(`thead [role="columnheader"][aria-colindex="${column}"]`)).toContainText((await cell.getAttribute('data-label'))!);
  }
}

test('a card’s values keep their own headings, on an invoice list and a line table', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  // Made-up rows: a posted invoice hides its date and status in the card, which is where a count of cells went wrong.
  const row = { id: ID, number: 'INV/26-27/0000277', partyId: ID, partyName: 'Made-up Ravi', businessDate: '2026-02-15', dueDate: null,
    status: 'posted', notes: null, total: '1180.00', paymentStatus: null };
  await page.route(/\/api\/sales\/invoices(\?|$)/, (r) => r.fulfill({ json: { items: [row], next: null } }));
  await page.goto('/sales/invoices');
  await headingsMatch(page, '1,180.00');
  await page.route(`**/api/opening/documents/invoice/${ID}`, (r) => r.fulfill({ json: openDoc }));
  await page.goto(`/accounts/vyapar/documents/invoice/${ID}`);
  await headingsMatch(page, '1,000.00');
});
