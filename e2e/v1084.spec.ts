// Test round only, never merged (radcore-erp#1084): the Payments list's total and a cancelled receipt's page. Made-up data.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { dec, formatMoney, roundMoney } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { as, btn, call, enc, main, narrow, today } from './o3.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] } });
test.describe.configure({ timeout: 180_000 });
const u = randomUUID().slice(0, 5).toUpperCase(), WHO = `L party ${u}`;
const say = (what: string, v: unknown) => console.log(`O1084 ${what} => ${JSON.stringify(v)}`);
type Row = { id: string; kind: string; status: string; amount: string };
const foot = async (page: Page) => (await main(page).locator('tfoot td').allInnerTexts()).map((x) => x.trim()).filter((x) => x !== '');
const left = (page: Page, label: string) => main(page).locator('.record-card').filter({ hasText: label }).locator('dd');

test('1084 one kind’s posted rows are totalled, and nothing is left of a cancelled or waiting receipt', async ({ page, baseURL }) => {
  await openYearFor(today); const { api: r } = await as(page, baseURL!, 'admin');
  const partyId = (await call<{ id: string }>(r, 'post', '/parties', { name: WHO, kinds: ['customer', 'supplier'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: '1 Test Road', addressLine2: null, city: 'Pune', pincode: '411001' })).id;
  const accounts = (await call<{ items: { id: string; cash: boolean }[] }>(r, 'get', `/money-accounts?input=${enc({})}`)).items, bank = accounts.find((a) => !a.cash)!.id, cash = accounts.find((a) => a.cash)!.id;
  const pay = (kind: string, amount: string, accountId = bank, more = {}) => call<{ id: string; status: string }>(r, 'post', '/payments', { kind, partyId, businessDate: today, amount, accountId, ...more });
  const stop = (id: string) => call(r, 'post', `/payments/${id}/cancel`, { id, businessDate: today, reason: 'E2E: bounced' });
  const first = await pay('receipt', '1000.50'), second = await pay('receipt', '2000.25'), bounced = await pay('receipt', '700.00'); await stop(bounced.id);
  const waiting = await pay('receipt', '210000.00', cash); expect(waiting.status).toBe('pending_approval'); await pay('payment', '5000.00'); const wrong = await pay('payment', '300.00'); await stop(wrong.id); await pay('refund', '100.00', bank, { refundOf: first.id });
  const all = (await call<{ items: Row[]; next: string | null }>(r, 'get', `/payments?input=${enc({ filter: {}, limit: 100 })}`)); expect(all.next).toBeNull();
  const want = (kind: string) => formatMoney(roundMoney(all.items.filter((x) => x.kind === kind && x.status === 'posted').reduce((t, x) => t.plus(x.amount), dec('0'))));
  say('posted by kind', ['receipt', 'payment', 'refund'].map((k) => [k, want(k), all.items.filter((x) => x.kind === k).length]));

  const open = async (q: string, n: number) => { await page.goto(`/accounts/payments${q}`); await expect(main(page).locator('tbody tr').filter({ has: page.locator('a[href^="/accounts/payments/"]') })).toHaveCount(n); };
  const count = (k?: string, s?: string) => all.items.filter((x) => (k === undefined || x.kind === k) && (s === undefined || x.status === s)).length;
  await open('', count()); await expect(main(page).locator('tfoot')).toHaveCount(0);
  // Chosen on the page, one after another.
  for (const [k, name] of [['receipt', 'Receipt'], ['payment', 'Payment'], ['refund', 'Refund']] as const) { await btn(page, name).click(); await expect(page).toHaveURL(new RegExp(`kind=${k}`)); await expect(main(page).locator('tbody a[href^="/accounts/payments/"]')).toHaveCount(count(k)); await expect.poll(() => foot(page), k).toEqual(['Total', want(k)]); }
  await main(page).getByRole('group', { name: 'What' }).getByRole('button', { name: 'All', exact: true }).click(); await expect(main(page).locator('tbody a[href^="/accounts/payments/"]')).toHaveCount(count()); await expect(main(page).locator('tfoot')).toHaveCount(0);
  for (const s of ['cancelled', 'draft']) { await open(`?kind=receipt&status=${s}`, count('receipt', s)); const f = await foot(page); say(`receipts, ${s}`, f); expect(f.filter((x) => /\d/.test(x)), s).toEqual([]); }
  await open('?kind=receipt&status=posted', count('receipt', 'posted')); expect(await foot(page)).toEqual(['Total', want('receipt')]);
  // Ticked rows: a cancelled or waiting one adds nothing; All gives no total for ticks either.
  await open('?kind=receipt', count('receipt')); const tick = (a: string) => main(page).locator('tbody tr').filter({ hasText: formatMoney(a) }).filter({ hasText: WHO }).getByRole('checkbox');
  if (await tick('700.00').count() === 1) {
    await tick('700.00').check(); const f = await foot(page); say('only the cancelled one ticked', f); expect(f.filter((x) => /\d/.test(x))).toEqual([]); await tick('210000.00').check(); await tick('1000.50').check(); await expect.poll(() => foot(page)).toEqual(['Selected total', formatMoney('1000.50')]);
    await main(page).getByRole('group', { name: 'What' }).getByRole('button', { name: 'All', exact: true }).click(); await expect(main(page).locator('tbody a[href^="/accounts/payments/"]')).toHaveCount(count()); await expect(main(page).locator('tfoot')).toHaveCount(0);
  } else say('no tick boxes on this list', await tick('700.00').count());
  await open('?kind=receipt', count('receipt')); await narrow(page); await page.setViewportSize({ width: 320, height: 640 }); const small = main(page).locator('tfoot'); say('foot at 320 px', [await small.isVisible(), await foot(page)]); await page.setViewportSize({ width: 1280, height: 720 });

  // D-085: the page of one cancelled there and then, of one cancelled before, of one waiting, and of one part refunded.
  await page.goto(`/accounts/payments/${second.id}`); await expect(left(page, 'Left')).toHaveText(formatMoney('2000.25')); await btn(page, 'Cancel it').click(); const d = page.getByRole('dialog'); await d.getByLabel('Reason').fill('E2E: bounced'); await d.getByRole('button', { name: 'Cancel it' }).click(); await expect(d).toHaveCount(0);
  await expect(left(page, 'Left')).toHaveText(formatMoney('0.00')); await expect(left(page, 'Amount')).toHaveText(formatMoney('2000.25')); for (const b of ['Apply to bills', 'Refund', 'Cancel it']) await expect(btn(page, b)).toHaveCount(0); say('buttons on a cancelled receipt', await main(page).locator('.kit-actions button').allInnerTexts());
  for (const [id, amount, rest] of [[bounced.id, '700.00', '0.00'], [waiting.id, '210000.00', '0.00'], [wrong.id, '300.00', '0.00'], [first.id, '1000.50', '900.50']] as const) { await page.goto(`/accounts/payments/${id}`); await expect(left(page, 'Amount')).toHaveText(formatMoney(amount)); await expect(left(page, 'Left')).toHaveText(formatMoney(rest)); }
  // The list follows the cancellation.
  await page.goto('/accounts/payments?kind=receipt'); await expect.poll(() => foot(page)).toEqual(['Total', formatMoney(roundMoney(dec(all.items.filter((x) => x.kind === 'receipt' && x.status === 'posted').reduce((t, x) => t.plus(x.amount), dec('0'))).minus('2000.25')))]);
});
