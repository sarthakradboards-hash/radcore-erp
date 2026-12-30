// Test round only, never merged (RAD-277, #836): the money on Quick bill, leaving it half typed, and a short screen. Made-up data.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { btn, main, sql } from './o3.ts';
import { add, counts, customer, fact, from, payment, seed } from './o250.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000, expectedStatuses: [503, 422] });
test.describe.configure({ timeout: 240_000 });
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(240_000); await seed(browser, baseURL!); });
const say = (what: string, v: unknown) => console.log(`O836M ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const last = async () => { const i = (await sql('select row_to_json(i) j from radcore.invoices i order by created_at desc limit 1'))[0]!['j'] as Record<string, unknown>; return Object.fromEntries(['total', 'taxable', 'cgst', 'sgst', 'igst', 'round_off'].map((k) => [k, i[k] == null ? null : Number(i[k])])); };
const paid = async () => (await sql('select amount::text a from radcore.payments order by created_at')).map((r) => Number(r['a']));
const row = (p: Page, n: number) => p.getByRole('group', { name: new RegExp(`^Payment ${n}:`) }).getByLabel('Amount');
/** 3 × 100.00 at 5% and 2 × 100.00 with no GST: 500.00 + CGST 7.50 + SGST 7.50 = 515.00 */
async function two(p: Page) { await p.goto('/sales/quick-bill'); await from(p); const a = await add(p, 'plain'); await expect(a.getByLabel('Rate before GST')).toHaveValue('100.00'); await a.getByLabel('Quantity').fill('3'); const b = await add(p, 'free'); await expect(b.getByLabel('Rate before GST')).toHaveValue('100.00'); await b.getByLabel('Quantity').fill('2'); await expect(fact(p, 'Total')).toHaveText('₹515.00'); return { a, b }; }

test('836m with and without GST, split in two, too much and too little, and what is saved', async ({ page }) => {
  const before = await counts(), was = (await paid()).length; await two(page); say('lines', await page.locator('.bill-amount').allInnerTexts()); await expect(page.locator('.bill-amount strong')).toHaveText(['₹315.00', '₹200.00']);
  await btn(page, 'Go to payment').click(); await expect(payment(page)).toBeFocused(); await btn(page, 'Add cash').click(); await expect(row(page, 1)).toHaveValue('515.00');
  await row(page, 1).fill('600.00'); await expect(page.getByRole('alert').filter({ hasText: 'The payments come to more than the bill of ₹515.00' }).first()).toBeVisible(); await btn(page, 'Validate').click(); await page.waitForTimeout(500); expect((await counts())['invoices'], 'too much: nothing saved').toBe(before['invoices']);
  await row(page, 1).fill('200.00'); await expect(fact(page, 'Left unpaid')).toHaveText('₹315.00'); say('too little', (await page.locator('.bill-side').innerText()).replace(/\s+/g, ' ').slice(0, 700));
  await btn(page, 'Validate').click().catch(() => undefined); await page.waitForTimeout(800); say('too little, pressed', [(await main(page).getByRole('alert').allInnerTexts()).filter((x) => x !== ''), (await counts())['invoices']]); expect((await counts())['invoices'], 'a walk-in who pays too little: nothing saved').toBe(before['invoices']);
  await btn(page, 'Add UPI').click(); const upi = page.getByRole('group', { name: /^Payment 2: UPI/ }); await expect(upi.getByLabel('Amount')).toHaveValue('315.00'); await upi.getByLabel('Paid into').selectOption({ index: 1 }); await expect(fact(page, 'Left unpaid')).toHaveText('₹0.00');
  await page.waitForTimeout(1500); say('paid in full after a refusal, the button says', await page.locator('.kit-save-bar .kit-button-primary').innerText()); const save = page.getByRole('radio', { name: /^Save/ }); if (await save.count() > 0) { say('the choice', [await save.isChecked(), await save.evaluate((e) => e.getBoundingClientRect().top > innerHeight)]); await save.check(); }
  await btn(page, 'Validate').click(); await expect(page.getByRole('heading', { name: /^Bill / })).toBeVisible({ timeout: 30_000 }); await expect(fact(page, 'Total')).toHaveText('₹515.00'); await expect(fact(page, 'Left unpaid')).toHaveText('₹0.00');
  const now = await last(); say('saved', now); expect(now['total']).toBe(515); expect(now['cgst']).toBe(7.5); expect(now['sgst']).toBe(7.5); expect((await paid()).slice(was).sort((x, y) => x - y)).toEqual([200, 315]); expect(Number((await counts())['invoices']) - Number(before['invoices'])).toBe(1);
});
test('836m a refused save, then a good one, makes one bill with one payment', async ({ page }) => {
  const before = await counts(); await two(page); await btn(page, 'Go to payment').click(); await btn(page, 'Add cash').click(); await expect(row(page, 1)).toHaveValue('515.00'); let refused = 0;
  await page.route('**/api/sales/quick-bills', (r) => { if (r.request().method() !== 'POST' || refused > 0) return r.continue(); refused += 1; return r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":{"code":"unavailable","message":"E2E down","requestId":"e2e"}}' }); });
  await expect(btn(page, 'Validate')).toBeEnabled(); await btn(page, 'Validate').click(); await expect.poll(() => refused).toBe(1); await expect(main(page).getByRole('alert').filter({ hasText: 'Something went wrong. Please try again.' }).first()).toBeVisible(); say('refused says', (await main(page).getByRole('alert').allInnerTexts()).filter((x) => x !== '')); await expect(row(page, 1)).toHaveValue('515.00');
  await btn(page, 'Validate').click(); await expect(page.getByRole('heading', { name: /^Bill / })).toBeVisible({ timeout: 30_000 }); const now = await counts(); say('one bill', { before, now }); for (const k of ['orders', 'deliveries', 'invoices', 'payments']) expect(Number(now[k]) - Number(before[k]), k).toBe(1);
});
test('836m leaving half typed asks, on both screens and from the payment step; No keeps everything', async ({ page, browserName }) => {
  for (const [name, path] of [['quick bill', '/sales/quick-bill'], ['new invoice', '/sales/invoices/new-items']] as const) {
    await page.goto('/sales/orders'); await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible(); const nav = page.locator(`a[href="${path}"]`).first(); if (await nav.count() > 0 && await nav.isVisible()) { await nav.click(); await expect(page).toHaveURL(new RegExp(path)); } else await page.goto(path);
    await from(page); const l = await add(page, 'plain'); await expect(l.getByLabel('Rate before GST')).toHaveValue('100.00'); await l.getByLabel('Quantity').fill('7');
    if (name === 'quick bill') { await btn(page, 'Go to payment').click(); await btn(page, 'Add cash').click(); await row(page, 1).fill('12.00'); } else await customer(page, 'Customer');
    const asked: string[] = []; page.on('dialog', (d) => { asked.push(d.message()); void d.dismiss(); });
    await page.getByRole('link', { name: 'Orders', exact: true }).first().click(); await page.waitForTimeout(500); await expect(page).toHaveURL(new RegExp(path)); expect(asked.length, `${name}: a link asks`).toBe(1);
    if (browserName !== 'webkit') { await page.evaluate(() => history.back()); await expect.poll(() => asked.length, { message: `${name}: Back asks` }).toBe(2); await expect(page).toHaveURL(new RegExp(path)); }
    say(`${name} asks`, asked); if (name === 'quick bill') { await expect(row(page, 1)).toHaveValue('12.00'); await btn(page, 'Back to the items').click(); } await expect(l.getByLabel('Quantity')).toHaveValue('7');
    page.removeAllListeners('dialog'); page.on('dialog', (d) => void d.accept()); await page.getByRole('link', { name: 'Orders', exact: true }).first().click(); await expect(page).toHaveURL(/\/sales\/orders$/); page.removeAllListeners('dialog'); }
});
test('836m a phone with its keyboard open: the box in use stays in sight, by touch and by Tab; the invoice’s top row fits', async ({ page }) => {
  const wrong: string[] = []; await two(page);
  const hid = () => page.evaluate(() => { const e = document.activeElement as HTMLElement, r = e.getBoundingClientRect(), s = document.querySelector('.kit-save-bar')!.getBoundingClientRect(), head = [...document.querySelectorAll<HTMLElement>('header')].map((h) => ['fixed', 'sticky'].includes(getComputedStyle(h).position) ? h.getBoundingClientRect().bottom : 0).reduce((a, b) => Math.max(a, b), 0); return { what: `${e.tagName} ${e.getAttribute('name') ?? e.textContent?.slice(0, 20)}`, low: e.closest('.kit-save-bar') === null && r.bottom > s.top + 1 && r.top < s.bottom ? Math.round(r.bottom - s.top) : 0, high: r.top < head - 1 && r.bottom > 0 && e.closest('header') === null ? Math.round(head - r.top) : 0, off: r.bottom > innerHeight + 1 || r.top < -1 }; });
  for (const step of ['items', 'payment']) { if (step === 'payment') { await page.setViewportSize({ width: 1366, height: 800 }); await btn(page, 'Go to payment').click(); await btn(page, 'Add cash').click(); await btn(page, 'Add UPI').click(); await row(page, 1).fill('1000000.00'); }
    for (const [w, h] of [[360, 400], [320, 360]] as const) { await page.setViewportSize({ width: w, height: h }); await page.waitForTimeout(200);
      for (const b of await page.locator('.bill').locator('input, select').all()) { if (!(await b.isVisible())) continue; await b.focus(); await page.waitForTimeout(60); const x = await hid(); if (/^BODY/.test(x.what)) continue; if (x.low > 0 || x.high > 0 || x.off) wrong.push(`${step} ${w}×${h} focused: ${JSON.stringify(x)}`); }
      await page.evaluate(() => { (document.activeElement as HTMLElement).blur(); scrollTo(0, 0); }); await page.locator('.bill input:visible').first().focus(); for (let i = 0; i < 14; i += 1) { await page.keyboard.press('Tab'); await page.waitForTimeout(60); const x = await hid(); if (/^BODY/.test(x.what)) break; if (/^BUTTON/.test(x.what)) continue; if (x.low > 0 || x.high > 0 || x.off) wrong.push(`${step} ${w}×${h} Tab ${i}: ${JSON.stringify(x)}`); }
      if (step === 'payment') { const cut = await row(page, 1).evaluate((e) => e.scrollWidth - e.clientWidth); if (cut > 0) wrong.push(`payment ${w}: ₹10 lakh cut by ${cut}`); } } }
  say('short screen', wrong); page.on('dialog', (d) => void d.accept()); const top: string[] = []; await page.setViewportSize({ width: 1366, height: 800 }); await page.goto('/sales/invoices/new-items'); await customer(page, 'Customer');
  for (let w = 1400; w >= 320; w -= 20) { await page.setViewportSize({ width: w, height: 800 }); await page.waitForTimeout(60); const r = await page.evaluate(() => { const b = [...document.querySelectorAll<HTMLElement>('.bill-top input, .bill-top select')].filter((e) => e.getBoundingClientRect().width > 40).map((e) => e.getBoundingClientRect()); let most = 0; for (const p of b) for (const q of b) if (p !== q && p.top < q.bottom - 2 && q.top < p.bottom - 2 && p.left < q.left) most = Math.max(most, Math.round(p.right - q.left)); return most; }); if (r > 0) top.push(`${w}: ${r}`); }
  say('New invoice, boxes over each other in the top row', top); expect(wrong).toEqual([]);
});
