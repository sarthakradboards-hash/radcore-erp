// Test round only, never merged (RAD-277, #836): Quick bill and New invoice. Made-up data.
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { btn, focused, main, sql } from './o3.ts';
import { add, CHASSIS, counts, customer, fact, from, ids, item, payment, seed, toPayment } from './o250.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000 });
test.describe.configure({ timeout: 240_000 });
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(240_000); await seed(browser, baseURL!); });
const say = (what: string, v: unknown) => console.log(`O836 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const shot = async (p: Page, name: string) => { if (test.info().project.name !== 'webkit') await p.screenshot({ path: `e2e/shots/836-${test.info().project.name}-${name}.png` }); };
const wrong = (p: Page) => p.evaluate(() => {
  const out: string[] = [], root = document.querySelector('.bill')!, over = document.documentElement.scrollWidth - document.documentElement.clientWidth; if (over > 0) out.push(`page scrolls sideways by ${over}`);
  const name = (e: Element) => `${e.tagName} ${(e.getAttribute('aria-label') ?? (e as HTMLInputElement).name ?? '') || (e.textContent ?? '').slice(0, 30)}`;
  const seen = (e: HTMLElement) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && e.closest('.visually-hidden') === null && getComputedStyle(e).clipPath === 'none'; };
  const parts = [...root.querySelectorAll<HTMLElement>('input, select, textarea, button, .bill-amount > *, .bill-total > *, .quick-n, .bill-x, legend')].filter(seen);
  for (const b of root.querySelectorAll('.bill-body')) if (b.scrollWidth > b.clientWidth + 1) out.push(`the ticket scrolls sideways ${b.scrollWidth}/${b.clientWidth}`);
  for (const e of parts) { const r = e.getBoundingClientRect(), card = e.closest('.kit-save-bar, .bill-card, .bill-below')?.getBoundingClientRect(), bar = e.closest('.kit-save-bar');
    if (card !== undefined && (r.left < card.left - 1 || r.right > card.right + 1)) out.push(`${name(e)} sticks out of its card`);
    if (e.matches('input:not([type=date]), button, .bill-amount > *, .bill-total > *') && e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0) out.push(`${name(e)} cut off ${e.scrollWidth}/${e.clientWidth} (${(e as HTMLInputElement).value ?? ''})`);
    for (const o of parts) if (o !== e && !e.contains(o) && !o.contains(e) && !e.matches('legend, .quick-n') && !o.matches('legend, .quick-n') && o.closest('.kit-save-bar') === bar) { const q = o.getBoundingClientRect(); if (r.left < q.right - 2 && q.left < r.right - 2 && r.top < q.bottom - 2 && q.top < r.bottom - 2 && name(e) < name(o)) out.push(`${name(e)} overlaps ${name(o)}`); } }
  return [...new Set(out)];
});
async function look(p: Page, name: string, found: string[], main_: string) {
  for (const [w, h] of [[1366, 768], [1100, 700], [1024, 768], [768, 1024], [360, 740], [320, 640]] as const) {
    await p.setViewportSize({ width: w, height: h }); await p.waitForTimeout(250);
    for (const x of await wrong(p)) found.push(`${name} ${w}: ${x}`);
    // The main button is on screen without scrolling, at the top and at the end of the page.
    for (const y of [0, 1e6]) { await p.evaluate((t) => window.scrollTo(0, t), y); await p.waitForTimeout(100); const b = await btn(p, main_).boundingBox(); if (b === null || b.y < 0 || b.y + b.height > h + 1) found.push(`${name} ${w}: ${main_} off screen at scroll ${y}: ${JSON.stringify(b)}`); if (y === 0 || w < 1025) await shot(p, `${name}-${w}${y === 0 ? '' : '-end'}`); }
    // Everything in the ticket can be brought clear of the held bar.
    for (const b of await p.locator('.bill-side .bill-body').locator('input, button').all()) { if (!(await b.isVisible())) continue; await b.focus(); const hid = await b.evaluate((e) => { const r = e.getBoundingClientRect(), s = document.querySelector('.kit-save-bar')!.getBoundingClientRect(); return r.bottom > s.top + 1 && r.top < s.bottom && r.left < s.right && r.right > s.left ? Math.round(r.bottom - s.top) : 0; }); if (hid > 0) found.push(`${name} ${w}: a box with the cursor is ${hid} px behind the bar`); }
    await p.evaluate(() => window.scrollTo(0, 0)); if (w === 1366 || w === 320) await expectAccessible(p);
  }
  say(`${name} layout so far`, found); await p.emulateMedia({ colorScheme: 'dark' }); await p.setViewportSize({ width: 1366, height: 768 }); await p.waitForTimeout(200); await expectAccessible(p); await shot(p, `${name}-dark`); await p.emulateMedia({ colorScheme: 'light' });
}
const saves = (p: Page) => { const s: string[] = []; p.on('request', (r) => { if (r.method() === 'POST' && /\/quick-bills(\/hold)?$/.test(new URL(r.url()).pathname)) s.push(r.postData() ?? ''); }); return s; };

test('836 quick bill: both steps at every width, long name, big amounts, discount, and what is saved', async ({ page }) => {
  const found: string[] = [], sent = saves(page), before = await counts();
  await page.goto('/sales/quick-bill'); await expect(btn(page, 'Go to payment')).toBeVisible(); await look(page, 'qb-empty', found, 'Go to payment');
  await btn(page, 'Go to payment').click(); await expect(payment(page)).toHaveCount(0); say('empty ticket says', await main(page).getByText(/ticket|line|item/i).allInnerTexts().then((x) => x.slice(0, 8)));
  await customer(page, 'Named customer'); await from(page);
  const long = await add(page, 'delivery'); await long.getByLabel('Quantity').fill('3'); await long.locator('.bill-pick input').first().fill('3'); await long.getByLabel('Rate before GST').fill('1234567.89'); await long.getByLabel(/^Discount/).fill('12.5');
  const s = await add(page, 'scooter'); await s.getByRole('checkbox', { name: new RegExp(CHASSIS[0]!) }).check(); await add(page, 'plain');
  // 3 × 12,34,567.89 = 37,03,703.67 less 12.5% = 32,40,740.71; + 5%; two more at 100.00 + 5%
  await expect(long.locator('.bill-amount strong')).toHaveText('₹34,02,777.75'); await expect(fact(page, 'Total')).toHaveText(/34,02,98[78]/);
  say('ticket', await page.locator('.bill-amount').allInnerTexts()); await look(page, 'qb-items', found, 'Go to payment');
  // Take the middle line off: the amounts stay with their own lines.
  const focusBefore = btn(page, `Remove ${item('scooter').name}`); await focusBefore.click(); await expect(page.getByRole('group', { name: item('scooter').name })).toHaveCount(0); say('cursor after removing a line', await focused(page));
  await expect(page.locator('.bill-line .bill-amount strong')).toHaveText(['₹34,02,777.75', '₹105.00']);
  await btn(page, 'Go to payment').click(); await expect(payment(page)).toBeFocused(); await btn(page, 'Add cash').click(); await btn(page, 'Add UPI').click(); await btn(page, 'Add card').click(); await btn(page, 'Add bank transfer').click().catch(async () => say('payment buttons', await page.locator('.bill-chips button').allInnerTexts()));
  await page.getByRole('group', { name: /^Payment 1: Cash/ }).getByLabel('Amount').fill('1000000.00'); await expect(page.locator('.bill-sold strong')).toHaveText(['₹34,02,777.75', '₹105.00']); await look(page, 'qb-payment', found, 'Validate');
  // Pressed as it is: every row says what it lacks and nothing is saved.
  await btn(page, 'Validate').click(); await page.waitForTimeout(400); say('unfinished payments: cursor, says', [await focused(page), await page.locator('.bill-pay').allInnerTexts()]); expect(sent).toHaveLength(0); await look(page, 'qb-payment-refused', found, 'Validate');
  for (const n of [4, 3, 2]) await btn(page, `Remove payment ${n}`).click().catch(() => say('no remove', n)); say('cursor after removing a payment', await focused(page));
  // The buyer has no credit, so the big line comes off and the rest is paid in full.
  await btn(page, 'Back to the items').click(); await btn(page, `Remove ${item('delivery').name}`).click(); await expect(fact(page, 'Total')).toHaveText('₹105.00'); await btn(page, 'Go to payment').click();
  await page.getByRole('group', { name: /^Payment 1: Cash/ }).getByLabel('Amount').fill('105.00'); await expect(page.locator('.bill-foot, .kit-save-bar').getByText(/Left unpaid ₹0\.00/)).toBeVisible(); await page.waitForTimeout(600);
  await btn(page, 'Validate').dblclick(); await expect(page.getByRole('heading', { name: /^Bill / })).toBeVisible(); expect(sent).toHaveLength(1);
  const now = await counts(); say('records', { before, now }); expect(Number(now['invoices']) - Number(before['invoices'])).toBe(1); expect(Number(now['payments']) - Number(before['payments'])).toBe(1);
  await page.setViewportSize({ width: 320, height: 640 }); await expectAccessible(page); expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0); await shot(page, 'qb-done-320');
  say('layout', found); expect(found).toEqual([]);
});
test('836 a rate or quantity typed with a space round it does not break the payment step', async ({ page }) => {
  await page.goto('/sales/quick-bill'); await from(page); const l = await add(page, 'plain');
  await expect(l.getByLabel('Rate before GST')).toHaveValue('100.00'); await l.getByLabel('Rate before GST').fill(' 100 '); await l.getByLabel('Quantity').fill(' 2 '); await l.getByLabel(/^Discount/).fill(' 10 ');
  await page.waitForTimeout(1500); say('spaces: ticket', await page.locator('.bill-side').innerText()); await btn(page, 'Go to payment').click(); await page.waitForTimeout(800);
  // Taken as if typed without the spaces, or refused at its box: never a broken page.
  await expect(page.getByRole('heading', { level: 1, name: 'Quick bill' })).toBeVisible(); const on = await payment(page).count(); say('spaces: on payment, reads', [on, await page.locator('.bill-side').innerText()]);
  if (on === 0) expect(await page.locator('.bill-line .kit-field-error, .bill-line [aria-invalid=true]').count()).toBeGreaterThan(0); else await expect(page.locator('.bill-sold strong')).toHaveText('₹189.00');
});
test('836 held bills under the ticket: Enter in one never saves the bill in hand', async ({ page }) => {
  const sent = saves(page); await toPayment(page); await btn(page, 'Add cash').click(); await expect(btn(page, 'Validate')).toBeEnabled();
  await btn(page, 'Back to the items').click(); await expect(page.getByRole('group', { name: item('plain').name }).getByLabel('Rate before GST')).toHaveValue('100.00');
  const l = page.getByRole('group', { name: item('plain').name }); await l.getByLabel('Rate before GST').fill('10.00'); await expect(fact(page, 'Total')).toHaveText('₹11.00'); // below cost: an approval
  await btn(page, 'Go to payment').click(); await page.getByRole('group', { name: /^Payment 1: Cash/ }).getByLabel('Amount').fill('11.00'); 
  const hold = page.getByRole('radio', { name: /^Hold it for approval/ }); await hold.check();
  // Typing on has the figures read again: the choice stands, all the way through.
  const paid = page.getByRole('group', { name: /^Payment 1: Cash/ }).getByLabel('Amount'); for (const v of ['5.00', '11.00']) { await paid.fill(v); for (let i = 0; i < 12; i += 1) { await expect(hold, `hold stands at ${v}`).toBeChecked({ timeout: 1_000 }); await page.waitForTimeout(100); } }
  await page.getByRole('button', { name: /^Hold/ }).click();
  await expect(page.getByRole('row').filter({ hasText: 'OB buyer' }).first()).toBeVisible(); expect(sent).toHaveLength(1); say('after a hold: cursor, step', [await focused(page), await page.locator('[aria-current]').allInnerTexts()]);
  await from(page); await add(page, 'plain'); await expect(fact(page, 'Total')).toHaveText('₹105.00'); await page.getByRole('button', { name: /^Discard/ }).first().click(); const d = page.getByRole('alertdialog').or(page.getByRole('dialog')); await expect(d).toBeVisible();
  await d.getByRole('button', { name: /Discard/ }).focus(); await page.keyboard.press('Enter'); await expect(d).toHaveCount(0); await expect(fact(page, 'Total')).toHaveText('₹105.00'); expect(sent).toHaveLength(1); say('after a discard: cursor', await focused(page));
  await expect(page.getByRole('group', { name: item('plain').name })).toBeVisible();
});
test('836 new invoice at every width, what the total waits for, and what is saved', async ({ page }) => {
  const found: string[] = [], sent = saves(page); await page.goto('/sales/invoices/new-items'); await expect(btn(page, 'Save the invoice')).toBeVisible();
  const foot = page.locator('.bill-sum'); const words = [await foot.innerText()]; await look(page, 'ni-empty', found, 'Save the invoice');
  await customer(page, 'Customer'); words.push(await foot.innerText()); await from(page); words.push(await foot.innerText()); const l = await add(page, 'delivery'); await l.getByLabel('Rate before GST').fill(''); await page.waitForTimeout(300); words.push(await foot.innerText()); say('the total waits for', words);
  await l.locator('.bill-pick input').first().fill('1'); await l.getByLabel('Rate before GST').fill('1234567.89'); await expect(fact(page, 'Total')).toHaveText(/12,96,296/); await btn(page, 'Add cash').click(); await page.getByRole('group', { name: /^Payment 1: Cash/ }).getByLabel('Amount').fill('1000000.00');
  await page.getByRole('radio', { name: 'Sent to the customer' }).check(); await look(page, 'ni-full', found, 'Save the invoice'); await page.getByRole('radio', { name: 'Sent to the customer' }).focus(); await page.keyboard.press('ArrowUp'); say('delivery choice by keyboard', await page.locator('.bill-top .kit-radio:has(input:checked)').allInnerTexts());
  await l.getByLabel('Rate before GST').fill('100.00'); await page.getByRole('group', { name: /^Payment 1: Cash/ }).getByLabel('Amount').fill('105.00'); await expect(page.locator('.kit-save-bar').getByText(/Left unpaid ₹0\.00/)).toBeVisible(); await page.waitForTimeout(600);
  await btn(page, 'Save the invoice').click(); await expect(page).toHaveURL(/\/sales\/invoices\/[0-9a-f-]{36}$/); expect(sent).toHaveLength(1); await expect(main(page).getByText('₹105.00').first()).toBeVisible();
  const [inv] = await sql(`select total, party_id from radcore.invoices order by created_at desc limit 1`); say('saved', inv); expect(inv!['party_id']).toBe(ids.buyer);
  // The other way out: Cancel goes to the list.
  await page.goto('/sales/invoices/new-items'); await main(page).getByRole('link', { name: 'Cancel', exact: true }).click(); await expect(page).toHaveURL(/\/sales\/invoices$/); say('layout', found); expect(found).toEqual([]);
});
