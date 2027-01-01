// Test round only (#1096, D-037): Return goods on a paid invoice, from the menu to the goods sold again. Made-up data.
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { btn, call, enc, main, showTheme, today } from './o3.ts';
import { approve, batchId, behind, CHASSIS, ids, item, seed, STORE, u } from './o250.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('accounts'), actionTimeout: 15_000, expectedStatuses: [409, 422] });
test.describe.configure({ timeout: 150_000 });
const say = (what: string, v: unknown) => console.log(`O1096 ${what} => ${JSON.stringify(v)}`), SN = CHASSIS.map((c) => `S${c}`);
type Sale = { invoice: { id: string; number: string; total?: string } };
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(240_000); await seed(browser, baseURL!); });
/** Sold and paid (or part paid) at the counter: each line an item, its batches and its serials. */
const sale = async (r: APIRequestContext, lines: [k: 'scooter' | 'two' | 'credit' | 'plain', batches: [string, string][], serials?: string[]][], cash: string | null) => call<Sale>(r, 'post', '/sales/quick-bills', { partyId: ids.buyer, businessDate: today, locationId: ids.store, notes: null, payments: cash === null ? [] : [{ method: 'cash', amount: cash }],
  lines: await Promise.all(lines.map(async ([k, batches, serials]) => ({ itemId: item(k).id, qty: String(batches.reduce((s, b) => s + Number(b[1]), 0)), rate: '100.00', discountPercent: '0', batches: await Promise.all(batches.map(async ([no, qty]) => ({ batchId: await batchId(item(k).id, no), qty }))), serials: serials ?? [] }))) });
const admin = <T>(b: Browser, baseURL: string, work: (r: APIRequestContext, o: APIRequestContext) => Promise<T>) => behind(b, baseURL, work);
const menu = async (p: Page, id: string) => { await p.goto(`/sales/invoices/${id}`); await main(p).getByRole('button', { name: 'More', exact: true }).click(); return p.getByRole('menuitem').allInnerTexts(); };
const filled = (p: Page) => main(p).locator('form').evaluate((f) => [...f.querySelectorAll('input,select')].map((e) => { const i = e as HTMLInputElement; const l = (i.labels?.[0]?.textContent ?? i.name).trim(); return i.type === 'checkbox' || i.type === 'radio' ? `${l}: ${i.checked ? 'on' : 'off'}` : `${l}: ${i.tagName === 'SELECT' ? (i as unknown as HTMLSelectElement).selectedOptions[0]?.textContent : i.value}`; }));
/** The place, the account and the reason: what the person has to say. */
async function rest(p: Page) { await p.getByLabel('Goods come back to').selectOption({ label: STORE }); await p.getByLabel(/^Reason/).fill('E2E: came back'); const a = p.getByLabel('Pay it from'); await a.selectOption({ label: (await a.locator('option', { hasText: /cash/i }).first().textContent())! }); }
const save = async (p: Page) => { const [r] = await Promise.all([p.waitForResponse((x) => x.request().method() === 'POST' && /\/credit-notes$/.test(new URL(x.url()).pathname), { timeout: 8000 }).catch(() => null), btn(p, 'Save the credit note').click()]); if (r === null) return { status: 0, sent: null, said: await main(p).locator('.kit-form-alert, [role=alert], .kit-field-error').allInnerTexts() }; return { status: r.status(), sent: r.request().postDataJSON() as { refund: unknown; lines: unknown[]; kind: string }, said: r.status() === 200 ? [] : await main(p).locator('.kit-form-alert, [role=alert], .kit-field-error').allInnerTexts() }; };

test('1096 two scooters, a part from two batches: all filled, saved, approved, and sold again', async ({ page, browser, baseURL }) => {
  const made = await admin(browser, baseURL!, (r) => sale(r, [['scooter', [['B1', '2']], [SN[0]!, SN[1]!]], ['two', [['B1', '3'], ['B2', '2']]]], '735.00'));
  const items = await menu(page, made.invoice.id); say('the menu of a paid invoice', items); expect(items).toContain('Return goods'); await page.getByRole('menuitem', { name: 'Return goods' }).click(); await expect(page.getByLabel('Refund amount')).toHaveValue('735.00');
  const form = await filled(page); say('the form as it opens', form); await expect(page.getByRole('radio', { name: 'Goods back' })).toBeChecked(); for (const s of [SN[0]!, SN[1]!]) await expect(page.getByRole('checkbox', { name: new RegExp(s) })).toBeChecked();
  const first = page.getByRole('group', { name: /^Line 1:/ }), second = page.getByRole('group', { name: /^Line 2:/ }); await expect(first.getByLabel('Quantity coming back')).toHaveValue('2'); await expect(second.getByLabel('Quantity coming back')).toHaveValue('5'); await expect(second.getByLabel(/^Into .*B1/)).toHaveValue('3'); await expect(second.getByLabel(/^Into .*B2/)).toHaveValue('2');
  await btn(page, 'Save the credit note').click(); await expect(page.getByLabel('Goods come back to')).toHaveAttribute('aria-invalid', 'true'); say('saved with nothing added', await main(page).locator('.kit-form-alert, [role=alert], .kit-field-error').allInnerTexts());
  await page.setViewportSize({ width: 320, height: 700 }); await page.waitForTimeout(250); expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0); await expectAccessible(page); await page.screenshot({ path: 'e2e/shots/o1096-form-320.png', fullPage: true }); await showTheme(page, 'dark'); await expectAccessible(page); await showTheme(page, 'light'); await page.setViewportSize({ width: 1366, height: 800 });
  await rest(page); const done = await save(page); say('saved', done); expect(done.status).toBe(200); await expect(page).toHaveURL(/credit-notes\/[0-9a-f-]{36}$/); const note = page.url().split('/').pop()!; say('the draft', (await main(page).innerText()).slice(0, 700)); await btn(page, 'Send for approval').click().catch(async () => say('send button', await main(page).getByRole('button').allInnerTexts()));
  await page.getByRole('dialog').getByRole('button', { name: /approval/i }).click(); await expect(page.getByRole('dialog')).toHaveCount(0); await admin(browser, baseURL!, (_r, o) => approve(o, 'credit-note', note)); await page.reload(); say('the note once approved', (await main(page).innerText()).slice(0, 900)); await expect(main(page)).toContainText('₹735.00');
  const after = await menu(page, made.invoice.id); say('the invoice’s menu once all is back', after); say('the invoice now', (await main(page).innerText()).slice(0, 500));
  if (after.includes('Return goods')) { await page.getByRole('menuitem', { name: 'Return goods' }).click(); await expect(page.getByLabel('Refund amount')).toBeVisible(); say('Return goods pressed again', await filled(page)); await rest(page); if ((await page.getByLabel('Refund amount').inputValue()) === '') await page.getByLabel('Pay it from').selectOption({ index: 0 }); say('and saved again', await save(page)); }
  // Back on the shelf: the same two units and all three of the first batch are sold once more.
  await admin(browser, baseURL!, (r) => sale(r, [['scooter', [['B1', '2']], [SN[0]!, SN[1]!]], ['two', [['B1', '3']]]], null));
});
test('1096 not paid, part paid: no Return goods, the credit note still there', async ({ page, browser, baseURL }) => {
  const [none, part] = await admin(browser, baseURL!, async (r) => [await sale(r, [['plain', [['B1', '1']]]], null), await sale(r, [['plain', [['B1', '2']]]], '100.00')]);
  for (const [what, s] of [['unpaid', none], ['part paid', part]] as const) { const m = await menu(page, s!.invoice.id); say(what, m); expect(m).not.toContain('Return goods'); expect(m).toContain('Credit note'); }
});
test.describe('the counter', () => { test.use({ storageState: stateFor('counter') }); test('1096 the counter: what is offered and filled', async ({ page, browser, baseURL }) => { const made = await admin(browser, baseURL!, (r) => sale(r, [['plain', [['B1', '1']]]], '105.00')); const m = await menu(page, made.invoice.id); say('counter menu', m); if (!m.includes('Return goods')) return; await page.getByRole('menuitem', { name: 'Return goods' }).click(); await expect(btn(page, 'Save the credit note')).toBeVisible(); say('counter form', await filled(page)); }); });
void u;
