// Test round only (#1096 new head, D-037): Return goods on a paid invoice, from the menu to the goods sold again. Made-up data.
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { btn, call, enc, main, showTheme, today } from './o3.ts';
import { approve, batchId, behind, CHASSIS, ids, item, seed, STORE, u } from './o250.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('accounts'), actionTimeout: 15_000, expectedStatuses: [409, 422] });
test.describe.configure({ timeout: 150_000 });
const say = (what: string, v: unknown) => console.log(`O1096b ${what} => ${JSON.stringify(v)}`), SN = CHASSIS.map((c) => `S${c}`);
type Sale = { invoice: { id: string; number: string; total?: string } };
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(240_000); await seed(browser, baseURL!); });
/** Sold and paid (or part paid) at the counter: each line an item, its batches and its serials. */
const sale = async (r: APIRequestContext, lines: [k: 'scooter' | 'quick' | 'two' | 'credit' | 'plain', batches: [string, string][], serials?: string[]][], cash: string | null) => call<Sale>(r, 'post', '/sales/quick-bills', { partyId: ids.buyer, businessDate: today, locationId: ids.store, notes: null, payments: cash === null ? [] : [{ method: 'cash', amount: cash }],
  lines: await Promise.all(lines.map(async ([k, batches, serials]) => ({ itemId: item(k).id, qty: String(batches.reduce((s, b) => s + Number(b[1]), 0)), rate: '100.00', discountPercent: '0', batches: await Promise.all(batches.map(async ([no, qty]) => ({ batchId: await batchId(item(k).id, no), qty }))), serials: serials ?? [] }))) });
const admin = <T>(b: Browser, baseURL: string, work: (r: APIRequestContext, o: APIRequestContext) => Promise<T>) => behind(b, baseURL, work);
const menu = async (p: Page, id: string) => { await p.goto(`/sales/invoices/${id}`); await main(p).getByRole('button', { name: 'More', exact: true }).click(); return p.getByRole('menuitem').allInnerTexts(); };
const filled = (p: Page) => main(p).locator('form').evaluate((f) => [...f.querySelectorAll('input,select')].map((e) => { const i = e as HTMLInputElement; const l = (i.labels?.[0]?.textContent ?? i.name).trim(); return i.type === 'checkbox' || i.type === 'radio' ? `${l}: ${i.checked ? 'on' : 'off'}` : `${l}: ${i.tagName === 'SELECT' ? (i as unknown as HTMLSelectElement).selectedOptions[0]?.textContent : i.value}`; }));
/** The place, the account and the reason: what the person has to say. */
async function rest(p: Page) { await p.getByLabel('Goods come back to').selectOption({ label: STORE }); await p.getByLabel(/^Reason/).fill('E2E: came back'); const a = p.getByLabel('Pay it from'); await a.selectOption({ label: (await a.locator('option', { hasText: /cash/i }).first().textContent())! }); }
const save = async (p: Page) => { const [r] = await Promise.all([p.waitForResponse((x) => x.request().method() === 'POST' && /\/credit-notes$/.test(new URL(x.url()).pathname), { timeout: 8000 }).catch(() => null), btn(p, 'Save the credit note').click()]); if (r === null) return { status: 0, sent: null, said: await main(p).locator('.kit-form-alert, [role=alert], .kit-field-error').allInnerTexts() }; return { status: r.status(), sent: r.request().postDataJSON() as { refund: unknown; lines: unknown[]; kind: string }, said: r.status() === 200 ? [] : await main(p).locator('.kit-form-alert, [role=alert], .kit-field-error').allInnerTexts() }; };

test('1096b nothing credited yet: the whole total is filled in', async ({ page, browser, baseURL }) => {
  const made = await admin(browser, baseURL!, (r) => sale(r, [['scooter', [['B1', '1']], [SN[2]!]], ['quick', [['B1', '1'], ['B2', '2']]]], '420.00')); await menu(page, made.invoice.id); await page.getByRole('menuitem', { name: 'Return goods' }).click(); await expect(page.getByLabel('Refund amount')).toHaveValue('420.00'); await rest(page); const done = await save(page); say('whole', done); expect(done.status).toBe(200);
});
for (const kind of ['value', 'goods'] as const) test(`1096b paid, with a credit note by ${kind} already`, async ({ page, browser, baseURL }) => {
  const made = await admin(browser, baseURL!, async (r, o) => { const s = await sale(r, [['credit', [['B1', kind === 'value' ? '1' : '2'], ['B2', '2']]]], kind === 'value' ? '315.00' : '420.00'); const inv = await call<{ lines: { id: string }[] }>(r, 'get', `/sales/invoices/${s.invoice.id}?input=${enc({ id: s.invoice.id })}`);
    const { id } = await call<{ id: string }>(r, 'post', '/sales/credit-notes', { invoiceId: s.invoice.id, kind, businessDate: today, locationId: kind === 'goods' ? ids.store : null, reason: 'E2E: earlier', refund: null, lines: [kind === 'value' ? { invoiceLineId: inv.lines[0]!.id, taxable: '50.00' } : { invoiceLineId: inv.lines[0]!.id, qty: '1', batches: [{ batchId: await batchId(item('credit').id, 'B1'), qty: '1' }], serials: [] }] });
    await call(r, 'post', `/sales/credit-notes/${id}/approval`, { id }); await approve(o, 'credit-note', id); return s; });
  const m = await menu(page, made.invoice.id); say(`menu after a ${kind} credit`, m); expect(m).toContain('Return goods'); await page.getByRole('menuitem', { name: 'Return goods' }).click(); await expect(page.getByLabel('Refund amount')).toBeVisible(); say(`filled after a ${kind} credit`, await filled(page)); await expect(page.getByLabel('Refund amount')).toHaveValue(''); await rest(page); await page.getByLabel('Pay it from').selectOption({ index: 0 }); const got = await save(page); say(`saved after a ${kind} credit`, got); await page.screenshot({ path: `e2e/shots/o1096b-after-${kind}.png`, fullPage: true });
  if (got.status === 200) { const id = page.url().split('/').pop()!; await btn(page, 'Send for approval').click(); const d = page.getByRole('dialog'); await d.getByRole('button', { name: /approval/i }).click(); await page.waitForTimeout(2000); say(`sent after a ${kind} credit`, [await d.count() > 0 ? await d.innerText() : 'sent', id]); if (await d.count() === 0) say('the owner’s approval', await admin(browser, baseURL!, (_r, o) => approve(o, 'credit-note', id).then(() => 'approved', (e: Error) => e.message.slice(0, 600)))); return; }
  // Lowered by hand as the PR says: one fewer of the first batch, and the refund with it.
  if (kind === 'goods') { await page.getByLabel('Quantity coming back').fill('3'); await page.getByLabel(/^Into .*B1/).fill('1');  const again = await save(page); say('lowered by hand', again); expect(again.status).toBe(200); }
});
void expectAccessible; void showTheme;
