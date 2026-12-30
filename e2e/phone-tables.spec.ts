// RAD-277: on a phone no list hides an amount, a status or a button off the side, sticks out of its card or breaks a
// word in two. Measured, at 320, 360 and 768 px.
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

const LISTS = [
  '/accounts/bank', '/accounts/bank/reconciliation', '/accounts/collect', '/accounts/expense-categories', '/approvals', '/accounts/expenses', '/accounts/gst/filings',
  '/accounts/gst/payments', '/accounts/journal', '/accounts/payments', '/accounts/payments/approvals', '/accounts/transfers',
  '/accounts/vyapar/documents', '/accounts/vyapar/opening', '/admin/locations', '/admin/price-approvals', '/admin/price-lists',
  '/admin/users', '/crm/leads', '/crm/lists', '/crm/sources', '/hr/hiring', '/hr/leave', '/hr/payroll', '/hr/payroll-payments',
  '/purchases/approvals', '/purchases/bills', '/purchases/bills/approvals', '/purchases/receipts', '/sales/approvals',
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
          if (!word[0].includes('@') && new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) found.push(`broken: ${word[0]}`);
        }
      }
    }
  }
  // Off the main list a card has no heading: every value but the first, and every total, says which column it is.
  for (const cell of document.querySelectorAll('.kit-table-cards:not(.kit-table-main) :is(tbody, tfoot) td')) {
    if (cell.getClientRects().length === 0 || cell.textContent === '') continue;
    if (cell.matches('.kit-pick, .kit-pick + td, tfoot td:nth-child(2), [colspan], [data-label=""]') || cell.querySelector(':scope > .kit-badge') !== null) continue;
    if (getComputedStyle(cell, '::before').content === 'none') found.push(`no column name: ${cell.textContent}`);
  }
  return [...new Set(found)];
}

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
      wrong.push(...(await page.evaluate(faults)).map((f) => `${path}: ${f}`));
      if ((await page.locator('.kit-table tbody tr').count()) === 0) empty.push(path);
    }
    // A list with no seeded rows was opened but not measured: say which, so nobody takes it as checked.
    console.log(`no rows at ${width}: ${empty.join(' ')}`);
    expect(wrong).toEqual([]);
    // Seeded rows are really there, so the measure above is not of empty tables.
    await page.goto('/admin/users');
    await expect(page.getByRole('row').nth(1)).toBeVisible();
  });
}
