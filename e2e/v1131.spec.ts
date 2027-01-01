// Test round only, never merged (radcore-erp#1131): a payment reference already used is asked about (D-084). Made-up data.
import { randomUUID } from 'node:crypto';
import { formatMoney } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { as, btn, call, enc, main, narrow, seedSales, today } from './o3.ts';

test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] }, expectedStatuses: [409, 422] });
test.describe.configure({ timeout: 300_000 });
const u = randomUUID().slice(0, 5).toUpperCase();
const say = (what: string, v: unknown) => console.log(`O1131 ${what} => ${JSON.stringify(v)}`);
const ASK = 'If this is different money, save again';
type Row = { id: string; kind: string; status: string; amount: string; number: string | null };

test('1131 a used reference is named and asked about, saved on going on, on the form and in the invoice’s dialog', async ({ page, browser, baseURL }) => {
  const s = await seedSales(browser, baseURL!), { api: r } = await as(page, baseURL!, 'admin');
  const money = (await call<{ items: { id: string; name: string; cash: boolean }[] }>(r, 'get', `/money-accounts?input=${enc({})}`)).items, [bank, other] = [money.find((a) => !a.cash)!, money.filter((a) => !a.cash)[1]!], cash = money.find((a) => a.cash)!;
  const all = async () => (await call<{ items: Row[] }>(r, 'get', `/payments?input=${enc({ filter: {}, limit: 100 })}`)).items, count = async () => (await all()).length;
  const pay = (data: object) => call<{ id: string; number: string; status: string }>(r, 'post', '/payments', { businessDate: today, accountId: bank.id, ...data });
  const fill = async (kind: 'receipt' | 'payment', who: string, amount: string, ref: string, account = bank.id) => {
    await page.goto('/accounts/payments/new'); await page.getByRole('radio', { name: kind === 'receipt' ? /^A receipt/ : /^A payment/ }).check(); const box = page.getByRole('combobox', { name: kind === 'receipt' ? 'Customer' : 'Supplier' }); await box.fill(who); await page.getByRole('option', { name: who }).first().click();
    await page.getByLabel('Amount', { exact: true }).fill(amount); await main(page).locator('select[name="accountId"]').selectOption(account); await page.getByLabel(/^Reference/).fill(ref);
  };
  const save = () => btn(page, 'Record it').click(), done = async (amount: string) => { await expect(main(page).locator('#payment-done')).toBeVisible(); await expect(main(page)).toContainText(formatMoney(amount)); };
  const asked = async (number: string) => { await expect(main(page)).toContainText(ASK); await expect(page.getByLabel(/^Reference/)).toHaveAccessibleDescription(new RegExp(`Already on ${number.replaceAll('/', '\\/')}`)); say('the question', (await main(page).locator('[role=alert], .kit-field-error').allInnerTexts()).filter((x) => x.trim() !== '')); };
  const supplier = `Odoo supplier ${s.u}`, ref = `UTR 44 ${u}`, loose = `utr44${u.toLowerCase()}`;

  // A receipt, then another with the same reference, written otherwise: named, nothing recorded, nothing typed lost.
  await fill('receipt', s.DEALER, '100.00', ref); await save(); await done('100.00'); const first = (await all()).find((x) => x.amount === '100.00')!; let n = await count();
  await fill('receipt', s.OTHER, '250.00', loose); await save(); await asked(first.number!); expect(await count()).toBe(n); await expect(page.getByLabel('Amount', { exact: true })).toHaveValue('250.00'); await expect(page.getByLabel(/^Reference/)).toHaveValue(loose); await narrow(page);
  await save(); await done('250.00'); expect(await count()).toBe(++n);
  // "Record another": a fresh form asks again. Another reference typed after the question is judged for itself.
  await btn(page, 'Record another').click(); await fill('receipt', s.OTHER, '260.00', ref); await save(); await expect(main(page)).toContainText(ASK); expect(await count()).toBe(n);
  const second = await pay({ kind: 'receipt', partyId: s.otherId, amount: '11.00', reference: `CHQ-9-${u}` }); n++; await page.getByLabel(/^Reference/).fill(`chq-9-${u}`); await save(); await asked(second.number); await page.getByLabel(/^Reference/).fill(`NEW-${u}`); await save(); await done('260.00'); n++; expect(await count()).toBe(n);
  // No question: another account, the other kind, no reference, a part of it, a wildcard, a cancelled one's.
  if (other !== undefined) { await fill('receipt', s.DEALER, '31.00', ref, other.id); await save(); await done('31.00'); n++; }
  await fill('payment', supplier, '32.00', ref); await save(); await done('32.00'); n++; const sent = (await all()).find((x) => x.amount === '32.00')!;
  for (const [i, x] of ['', '', `UTR 44`, `%${u}`, `UTR_44_${u}`].entries()) { await fill('receipt', s.DEALER, `${40 + i}.00`, x); await save(); await done(`${40 + i}.00`); n++; } expect(await count()).toBe(n);
  const gone = await pay({ kind: 'receipt', partyId: s.otherId, amount: '12.00', reference: `GONE-${u}` }); await call(r, 'post', `/payments/${gone.id}/cancel`, { id: gone.id, businessDate: today, reason: 'E2E: bounced' }); await fill('receipt', s.OTHER, '61.00', `gone-${u}`); await save(); await done('61.00');
  // A supplier payment with a used reference; and one that only waits for approval is named by its date.
  n = await count(); await fill('payment', supplier, '33.00', loose); await save(); await asked(sent.number!); expect(await count()).toBe(n); await save(); await done('33.00'); expect(await count()).toBe(++n);
  const waits = await pay({ kind: 'receipt', partyId: s.otherId, amount: '210000.00', accountId: cash.id, reference: `WAIT-${u}` }); expect(waits.status).toBe('pending_approval'); await fill('receipt', s.OTHER, '62.00', `wait-${u}`, cash.id); await save(); await expect(main(page)).toContainText(/already on one dated .* waiting for approval/); n = await count();

  // The invoice's own dialog: 2,100.00 due.
  const d = page.getByRole('dialog', { name: 'Register payment' }), open = async (amount: string, x: string) => { await btn(page, 'Register payment').first().click(); await expect(d).toBeVisible(); await d.getByLabel('Amount', { exact: true }).fill(amount); await d.getByLabel('Money account').selectOption(bank.id); await d.getByLabel(/^Reference/).fill(x); }, send = () => d.getByRole('button', { name: 'Register payment' }).click();
  page.on('dialog', (x) => { void x.accept(); });
  await page.goto(`/sales/invoices/${s.open.id}`); await open('300.00', loose); await send(); await expect(d).toContainText(ASK); await expect(d).toContainText(`already on `); expect(await count()).toBe(n); await expect(d.getByLabel('Amount', { exact: true })).toHaveValue('300.00'); await narrow(page);
  await send(); await expect(d).toHaveCount(0); const due = main(page).locator('.record-card').filter({ hasText: 'Amount due' }).locator('dd'); await expect(due).toHaveText(formatMoney('1800.00')); expect(await count()).toBe(++n);
  // Once that is saved, the same reference a third time, from the same page, is a new payment: asked about again? Reported, and judged at the end.
  await open('200.00', loose); await send(); await expect.poll(async () => (await d.count()) === 0 || (await d.innerText()).includes(ASK)).toBe(true); const again = await d.count() === 1; say('the same reference once more from the same invoice page is asked about', again);
  if (again) { await d.getByRole('button', { name: /cancel/i }).click(); await expect(d).toHaveCount(0); }
  // Told, closed without saving, opened again: told again?
  const fresh = await pay({ kind: 'receipt', partyId: s.otherId, amount: '13.00', reference: `TWICE-${u}` }); await page.goto(`/sales/invoices/${s.open.id}`); await open('150.00', `twice-${u}`); await send(); await expect(d).toContainText(fresh.number); await d.getByRole('button', { name: /cancel/i }).click(); await expect(d).toHaveCount(0);
  n = await count(); await open('150.00', `twice-${u}`); await send(); await expect.poll(async () => (await d.count()) === 0 || (await d.innerText()).includes(ASK)).toBe(true); const reopened = await d.count() === 1; say('told, closed, and opened again: asked about', reopened);
  expect.soft(again, 'a third payment with the same reference from the same page is asked about').toBe(true); expect.soft(reopened, 'asked again after closing the dialog').toBe(true);
  // A refund of a receipt may carry the receipt's reference.
  expect((await pay({ kind: 'refund', partyId: s.dealerId, amount: '5.00', refundOf: first.id, reference: ref })).status).toBe('posted');
});
