// On a laptop and a tablet, a date in a list is on one line, and a list that fits needs no swiping; on a phone, a
// statement's dates and numbers stay whole in WebKit too (RAD-277).
import { randomUUID } from 'node:crypto';
import { indiaDate } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ storageState: stateFor('admin') });

// Lists whose rows come with the database, so there is a date to measure on each.
const PAGES = ['/accounts/tds/rates', '/admin/rcm-rules'];
// Ten columns don't fit a tablet, however they are spaced.
const WIDE_AT_768 = '/accounts/tds/rates';

for (const width of [768, 1366]) {
  test(`dates are whole and lists fit at ${width} px`, async ({ page, browserName }) => {
    test.skip(browserName === 'webkit'); // there for the phone test below
    await page.setViewportSize({ width, height: 900 });
    for (const path of PAGES) {
      await page.goto(path);
      await expect(page.locator('.kit-table .kit-date').first()).toBeVisible();
      const found = await page.evaluate(() => ({
        // A span broken over two lines has two boxes.
        broken: Array.from(document.querySelectorAll('.kit-table td .kit-date'), (d) => (d.getClientRects().length > 1 ? d.textContent : null)).filter(Boolean),
        swipes: Array.from(document.querySelectorAll('.kit-table-scroll'), (s) => s.scrollWidth - s.clientWidth).filter((more) => more > 1),
      }));
      expect(found.broken, path).toEqual([]);
      if (width !== 768 || path !== WIDE_AT_768) expect(found.swipes, path).toEqual([]);
    }
  });
}

test('a party’s statement keeps its dates and numbers whole at 320 px', async ({ page, baseURL }) => {
  const today = indiaDate(new Date());
  await openYearFor(today);
  const post = async (path: string, data: unknown) => {
    const res = await page.request.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin: baseURL! } });
    expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
    return (await res.json()) as { id: string };
  };
  const { id: partyId } = await post('/parties', { name: `Phone statement ${randomUUID().slice(0, 6)}`, kinds: ['customer'], gstin: null, pan: null,
    composition: false, stateCode: '27', phone: null, email: null, addressLine1: '1 Road', addressLine2: null, city: 'Pune', pincode: '411001' });
  const money = (await (await page.request.get('/api/money-accounts?input=%7B%7D')).json()) as { items: { id: string; cash: boolean }[] };
  await post('/payments', { kind: 'receipt', partyId, businessDate: today, amount: '25.00', accountId: money.items.find((a) => !a.cash)!.id });
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto(`/accounts/collect/${partyId}`);
  const whole = page.locator('.kit-table td .kit-date');
  // The receipt's own date and numbers, so the statement has loaded.
  await expect(whole.filter({ hasText: /^[A-Z]+\// }).first()).toBeVisible();
  expect(await whole.evaluateAll((all) => all.filter((d) => d.getClientRects().length > 1).map((d) => d.textContent))).toEqual([]);
});
