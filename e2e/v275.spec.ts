// Test round only, never merged (RAD-275): Apply and Undo of a supplier's credits on To pay. Made-up data.
import { randomBytes, randomUUID } from 'node:crypto';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { postEntry } from '@radcore/lib-accounts';
import { formatMoney, moneyString, quantityString, unitPriceString } from '@radcore/lib-common';
import type { Ctx } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { postSupplierCredit } from '@radcore/lib-purchasing';
import pg from 'pg';
import { gstinCheckChar } from '../packages/lib-common/src/identity.ts';
import { expect, expectAccessible, test } from './fixtures.ts';
import { as, btn, call, enc, focused, main, sql, today } from './o3.ts';
import { apiSignIn, seedPerson, seedReadyFile, seedRole, stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ storageState: stateFor('admin'), actionTimeout: 15_000 });
test.describe.configure({ timeout: 240_000 });
const u = randomUUID().slice(0, 6).toUpperCase();
const tag = () => randomUUID().slice(0, 6).toUpperCase();
const day = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
const rs = (v: string) => formatMoney(v);
const m = (v: string) => moneyString().parse(v);
const say = (what: string, v: unknown) => console.log(`O275 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
let api: APIRequestContext;
let account = '', category = '', claimed = '', itemId = '', section = '';

/** Runs the real services as the app's own login, as seed-stock.ts does, for what no screen or route makes on its own. */
async function inside<T>(work: (ctx: Ctx) => Promise<T>): Promise<T> {
  const pool = new pg.Pool({ connectionString: process.env['E2E_DATABASE_URL']!, max: 1 });
  try {
    return await runInTransaction(createDatabase(pool), { readOnly: false, isolation: 'read committed' }, { kind: 'system', name: 'e2e-seed',
      permissions: ['purchasing:read', 'warranty_claims:write', 'items:read', 'stock:read', 'cost:read', 'parties:read', 'expenses:write', 'payments:write'] }, randomUUID(), work);
  } finally { await pool.end(); }
}
const newGstin = () => { const f = `27AAAAA${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}${'ABCDEFGH'[randomBytes(1)[0]! % 8]!}1Z`; return `${f}${gstinCheckChar(f)}`; };
type Supplier = { id: string; name: string; gstin: string };
async function supplier(name: string): Promise<Supplier> {
  const gstin = newGstin();
  const { id } = await call<{ id: string }>(api, 'post', '/parties', { name, kinds: ['supplier'], gstin, pan: gstin.slice(2, 12), composition: false, stateCode: '27',
    phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null });
  return { id, name, gstin };
}
/** A posted bill on credit, `ago` days old and due that day: an expense of `amount`; `tds` under 194C-O, `gst` claiming 18%. */
async function bill(s: Supplier, number: string, ago: number, amount: string, o: { tds?: boolean; gst?: boolean } = {}) {
  const half = o.gst === true ? (Number(amount) * 0.09).toFixed(2) : '0', date = day(ago);
  const { id } = await call<{ id: string }>(api, 'post', '/expenses', { businessDate: date, supplierId: s.id, supplierInvoiceNumber: number, supplierInvoiceDate: date,
    supplierGstin: s.gstin, payFromAccountId: null, statedTotal: (Number(amount) + 2 * Number(half)).toFixed(2), fileId: await seedReadyFile('expense_bill'), notes: null,
    lines: [{ categoryId: o.gst === true ? claimed : category, accountId: account, description: null, taxable: amount, gstRate: o.gst === true ? '18' : '0', cgst: half, sgst: half, igst: '0',
      tdsSectionId: o.tds === true ? section : null }] });
  await call(api, 'post', `/expenses/${id}/post`, { id });
  return id;
}
/** Money paid in Vyapar before the move. */
async function advance(s: Supplier, number: string, ago: number, amount: string) {
  const id = String((await sql(`insert into radcore.opening_payments (party_id, business_date, number, document_date, total) values ($1, $2, $3, $2, $4) returning id`, [s.id, day(ago), number, amount]))[0]!['id']);
  await inside((ctx) => postEntry(ctx, { kind: 'opening', businessDate: day(ago), source: { table: 'opening_payments', id },
    lines: [{ account: { system: 'creditors' }, partyId: s.id, debit: m(amount) }, { account: { system: 'sales' }, credit: m(amount) }] }));
  return id;
}
/** A warranty claim's credit note: `qty` at 1,000.00 and 5% GST. */
const note = async (s: Supplier, number: string, qty: string) => { const fileId = await seedReadyFile('supplier_credit'); return (await inside((ctx) => postSupplierCredit(ctx, { supplierId: s.id, businessDate: today, noteNumber: number, noteDate: today, fileId,
  lines: [{ itemId, qty: quantityString().parse(qty), rate: unitPriceString().parse('1000') }] }))).id; };

test.beforeAll(async ({ baseURL }) => {
  test.setTimeout(240_000);
  api = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `C setup ${u}` })).email);
  for (const d of [today, day(3), day(200)]) await openYearFor(d);
  const chart = await call<{ items: { id: string; type: string; controlKind: string }[] }>(api, 'get', `/accounts?input=${enc({})}`);
  account = (await call<{ id: string }>(api, 'post', '/accounts', { name: `C cost ${u}`, parentId: chart.items.find((a) => a.type === 'expense' && a.controlKind === 'none')!.id })).id;
  category = (await call<{ id: string }>(api, 'post', '/expense-categories', { name: `C category ${u}`, credit: 'blocked', blockedClause: '(b)(i)', accountIds: [account] })).id;
  claimed = (await call<{ id: string }>(api, 'post', '/expense-categories', { name: `C claimed ${u}`, credit: 'allowed', blockedClause: null, accountIds: [account] })).id;
  await call(api, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
  const goods = await call<{ id: string }>(api, 'post', '/item-categories', { name: `C goods ${u}` });
  itemId = (await call<{ id: string }>(api, 'post', '/items', { sku: `C-${u}`, name: `C part ${u}`, categoryId: goods.id, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '500' })).id;
  section = String((await sql(`select id from radcore.tds_sections where code = '194C-O'`))[0]!['id']);
});
test.afterAll(async () => { await api?.dispose(); });

type Read = { outstanding: string; overdue: string; dueThisWeek: string; notOnABill: string; bills: { id: string; table: string; number: string | null; open: string; paid: string }[];
  credits: { id: string; table: string; number: string | null; amount: string; left: string }[]; applied: { id: string; creditNumber: string | null; documentNumber: string | null; amount: string }[] };
const read = async (id: string) => { const res = await api.get(`/api/to-pay/${id}?input=${enc({ id })}`, { headers: { 'sec-fetch-site': 'same-origin' } }); expect(res.status()).toBe(200); return (await res.json()) as Read; };
/** Every live row of a credit: what was applied less what was undone, straight from the database. */
const rows = async (creditId: string) => (await sql('select direction, amount::text from radcore.credit_applications where credit_id = $1 order by posted_at', [creditId])).map((r) => `${r['direction']} ${r['amount']}`);
type Want = { owed: string; overdue: string; week: string; loose: string; bills: Record<string, string>; credits: Record<string, string>; applied: string[] };
const card = (p: Page, term: string) => main(p).locator(`dt:text-is("${term}") + dd`).first();
const table = (p: Page, name: string) => main(p).getByRole('region', { name, exact: true });
const line = (p: Page, name: string, number: string) => table(p, name).locator('tbody tr').filter({ hasText: number });
/** The hand-worked figures, on the screen as it stands, then in To pay's list, the payables ageing and the Creditors account. */
async function agree(p: Page, s: Supplier, want: Want, when: string) {
  for (const [term, v] of [['Owed', want.owed], ['Overdue', want.overdue], ['Due this week', want.week], ['Not on a bill', want.loose]] as const) await expect(card(p, term), `${when}: ${term}`).toHaveText(rs(v));
  for (const [name, list, cell] of [['Open bills', want.bills, 0], ['Credits not used', want.credits, 0]] as const) {
    void cell; const n = Object.keys(list).length;
    if (n === 0) await expect(table(p, name), `${when}: no ${name}`).toHaveCount(0); else await expect(table(p, name).locator('tbody tr'), `${when}: ${name}`).toHaveCount(n);
    for (const [number, v] of Object.entries(list)) await expect(line(p, name, number).locator('.to-pay-figure'), `${when}: ${number}`).toHaveText(rs(v));
  }
  if (want.applied.length === 0) await expect(table(p, 'Credits applied'), `${when}: nothing applied`).toHaveCount(0);
  else await expect(table(p, 'Credits applied').locator('tbody tr td.kit-numeric'), `${when}: applied`).toHaveText(want.applied.map(rs));
  if (Object.keys(want.bills).length === 0) await expect(main(p)).toContainText('No bill is open.');
  const r = await read(s.id);
  expect({ owed: r.outstanding, overdue: r.overdue, week: r.dueThisWeek, loose: r.notOnABill, bills: Object.fromEntries(r.bills.map((b) => [b.number, b.open])),
    credits: Object.fromEntries(r.credits.map((c) => [c.number, c.left])), applied: r.applied.map((a) => a.amount) }, `${when}: the server`).toEqual(want);
  type Aged = { partyId: string; balance: string; notDue: string; days1to30: string; days31to60: string; days61to90: string; over90: string; notOnABill: string };
  const every = async <T extends { partyId: string }>(path: string, filter: object) => { for (let after: string | undefined; ;) { const page = await call<{ items: T[]; next: string | null }>(api, 'get', `${path}?input=${enc({ filter, limit: 200, ...(after === undefined ? {} : { after }) })}`);
    const hit = page.items.find((i) => i.partyId === s.id); if (hit !== undefined || page.next === null) return hit; after = page.next; } };
  const aged = await every<Aged>('/reports/ageing', { side: 'payable' }), listed = await every<{ partyId: string; outstanding: string; overdue: string; dueThisWeek: string; notOnABill: string }>('/to-pay', {});
  const late = aged === undefined ? '0.00' : [aged.days1to30, aged.days31to60, aged.days61to90, aged.over90].reduce((t, v) => t + Number(v), 0).toFixed(2);
  if (aged !== undefined) expect([aged.balance, late, aged.notDue, aged.notOnABill], `${when}: the ageing`).toEqual([want.owed, want.overdue, want.week, want.loose]); else expect(want.owed, `${when}: not in the ageing`).toBe('0.00');
  if (listed !== undefined) expect([listed.outstanding, listed.overdue, listed.dueThisWeek, listed.notOnABill], `${when}: the list`).toEqual([want.owed, want.overdue, want.week, want.loose]);
  const [ledger] = await sql(`select (sum(l.credit) - sum(l.debit))::numeric(18, 2)::text v from radcore.journal_lines l join radcore.accounts a on a.id = l.account_id where a.system_key = 'creditors' and l.party_id = $1`, [s.id]);
  expect(ledger!['v'], `${when}: the Creditors account`).toBe(want.owed);
}
const applying = (p: Page) => p.getByRole('dialog', { name: /^Apply / });
const undoing = (p: Page) => p.getByRole('dialog', { name: 'Reverse this application' });
const amount = (p: Page) => applying(p).getByLabel('Amount', { exact: true });
const save = (p: Page) => applying(p).getByRole('button', { name: 'Apply it', exact: true });
const undoIt = (p: Page) => undoing(p).getByRole('button', { name: 'Reverse the application', exact: true });
const visit = async (p: Page, s: Supplier) => { await p.goto(`/accounts/to-pay/${s.id}`); await expect(p.getByRole('heading', { level: 1 })).toHaveText(s.name); };
const open = async (p: Page, number: string) => { await btn(p, `Apply ${number}`).click(); await expect(applying(p)).toBeVisible(); };
const openUndo = async (p: Page, v: string, on: string) => { await btn(p, `Undo ${rs(v)} applied to ${on}`).click(); await expect(undoing(p)).toBeVisible(); };
const done = (p: Page) => expect(p.getByRole('dialog')).toHaveCount(0, { timeout: 20_000 });
const pick = async (p: Page, number: string) => { const box = applying(p).getByLabel('Bill', { exact: true }); await box.selectOption({ label: (await box.locator('option', { hasText: number }).textContent())! }); };
const twice = (_p: Page, b: ReturnType<typeof save>) => b.evaluate((e: HTMLElement) => { e.click(); e.click(); setTimeout(() => e.click(), 60); });
const refused = async (p: Page, words: RegExp | string) => { await expect(p.getByRole('dialog').getByText(words).first()).toBeVisible(); };
const undo = async (p: Page, v: string, on: string) => { await openUndo(p, v, on); await undoing(p).getByLabel('Reason').fill('Applied in error'); await undoIt(p).click(); await done(p); };
const wrong = (p: Page) => p.evaluate(() => {
  const out: string[] = [], over = document.documentElement.scrollWidth - document.documentElement.clientWidth; if (over > 0) out.push(`page scrolls sideways by ${over}`);
  const name = (e: Element) => `${e.tagName} "${(e.textContent ?? '').trim().slice(0, 40)}"`;
  for (const b of document.querySelectorAll('.kit-table-scroll')) if (b.scrollWidth > b.clientWidth + 1) out.push(`a table swipes sideways ${b.scrollWidth}/${b.clientWidth}`);
  const root = document.querySelector('[role=dialog]') ?? document.querySelector('#main')!, edge = root.getBoundingClientRect();
  const leaf = [...root.querySelectorAll<HTMLElement>('td, th, dd, dt, button, input, select, a, legend, label, .to-pay-line > span')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && e.closest('.visually-hidden') === null && getComputedStyle(e).clipPath === 'none' && (e.closest('thead') === null || getComputedStyle(e.closest('thead')!).clipPath === 'none') && getComputedStyle(e).visibility !== 'hidden'; });
  for (const e of leaf) { const g = document.createRange(); g.selectNodeContents(e); const q = g.getBoundingClientRect(), r = e.getBoundingClientRect(); if (r.right > edge.right + 1 || q.right > edge.right + 1) out.push(`${name(e)} goes past the edge`);
    if (e.matches('input:not([type=date]), select, button') && e.scrollWidth > e.clientWidth + 1) out.push(`${name(e)} ${(e as HTMLInputElement).value ?? ''} cut off ${e.scrollWidth}/${e.clientWidth}`);
    // A sum or a date is never broken over two lines.
    const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n !== null; n = w.nextNode()) for (const m of (n.textContent ?? '').matchAll(/₹[\d,.]+|\d\d-\d\d-\d{4}/g)) { g.setStart(n, m.index); g.setEnd(n, m.index + m[0].length); if (new Set([...g.getClientRects()].map((c) => Math.round(c.top))).size > 1) out.push(`${m[0]} is broken in ${name(e)}`); } }
  for (const e of document.querySelectorAll<HTMLElement>('#main td')) { const q = e.getBoundingClientRect(), n = (e.textContent ?? '').trim().length; if (n > 6 && q.height > 100 && q.width < 150 && document.querySelector('[role=dialog]') === null) out.push(`${name(e)} squeezed to ${Math.round(q.width)} wide, ${Math.round(q.height)} tall`); }
  return [...new Set(out)];
});

test.describe('275 money', () => { test.use({ expectedStatuses: [400, 409, 422] });
test('275-1 a credit note in parts, over the limits, and back', async ({ page }) => {
  // Bill A 1,000.00 due three days ago; bill B 40,000.00 less TDS 2% = 800.00, so 39,200.00 owed, due today; credit 2 x 1,000.00 + 5% = 2,100.00.
  // Owed 1,000 + 39,200 - 2,100 = 38,100.00 throughout: applying moves money between the bill and "not on a bill".
  const s = await supplier(`C parts ${u}`), A = `A-${tag()}`, B = `B-${tag()}`, C = `CN-${tag()}`; await bill(s, A, 3, '1000'); const tdsBill = await bill(s, B, 0, '40000', { tds: true }); const creditId = await note(s, C, '2');
  const before: Want = { owed: '38100.00', overdue: '1000.00', week: '39200.00', loose: '-2100.00', bills: { [A]: '1000.00', [B]: '39200.00' }, credits: { [C]: '2100.00' }, applied: [] };
  await visit(page, s); await agree(page, s, before, 'before');
  const tile = async () => { const d = await page.context().newPage(); await d.goto('/dashboard'); const k = main(d).locator('.dash-kpi', { hasText: 'To pay' }); await expect(k.locator('.dash-kpi-value')).toBeVisible(); const x = (await k.innerText()).replace(/\s+/g, ' '); await d.close(); return x; };
  const rupees = (x: string) => [...x.matchAll(/-?₹[\d,.]*\d/g)].map((v) => Number(v[0].replace(/[₹,]/g, ''))); const was = await tile();
  await open(page, C); await expect(applying(page)).toContainText(`${rs('2100')} of this credit is not used yet`); await expect(amount(page)).toHaveValue('1000.00'); expect(await applying(page).getByLabel('Bill', { exact: true }).locator('option').allInnerTexts()).toHaveLength(2);
  say('the bills offered', await applying(page).getByLabel('Bill', { exact: true }).locator('option').allInnerTexts());
  for (const bad of ['0', '-5', 'abc', '', '1.234']) { await amount(page).fill(bad); await save(page).click(); await expect(amount(page), `"${bad}"`).toHaveAttribute('aria-invalid', 'true'); say(`amount "${bad}"`, await applying(page).locator('.kit-field-error').allInnerTexts()); }
  await amount(page).fill('1000.01'); await save(page).click(); await refused(page, 'That is more than is left to pay on a bill.');
  await pick(page, B); await expect(amount(page), 'the smaller of the two').toHaveValue('2100.00'); await amount(page).fill('2100.01'); await save(page).click(); await refused(page, 'That is more than is left of the credit.');
  const date = applying(page).getByLabel('Applied on'); await amount(page).fill('10'); await date.fill(day(1)); await save(page).click(); await refused(page, /can’t be before the credit or the bill/); await date.fill(day(-1)); await save(page).click(); await refused(page, /after today/);
  await date.fill(''); await save(page).click(); await expect(date).toHaveAttribute('aria-invalid', 'true'); say('no date', await applying(page).locator('.kit-field-error').allInnerTexts());
  expect(await rows(creditId), 'nothing was applied by a refusal').toEqual([]);
  await date.fill(today); await pick(page, A); await expect(amount(page)).toHaveValue('1000.00'); await amount(page).fill('250.25'); await save(page).click(); await done(page);
  const one: Want = { owed: '38100.00', overdue: '749.75', week: '39200.00', loose: '-1849.75', bills: { [A]: '749.75', [B]: '39200.00' }, credits: { [C]: '1849.75' }, applied: ['250.25'] };
  await agree(page, s, one, 'after 250.25 on A'); say('focus after a part', await focused(page));
  const now = await tile(); say('dashboard, before and after', [was, now]); expect(rupees(now)[0]).toBe(rupees(was)[0]); expect(Number((rupees(was)[1]! - rupees(now)[1]!).toFixed(2)), 'overdue falls by 250.25').toBe(250.25);
  await open(page, C); await pick(page, B); await expect(amount(page)).toHaveValue('1849.75'); await amount(page).fill('99.50'); await save(page).click(); await done(page);
  const two: Want = { owed: '38100.00', overdue: '749.75', week: '39100.50', loose: '-1750.25', bills: { [A]: '749.75', [B]: '39100.50' }, credits: { [C]: '1750.25' }, applied: ['99.50', '250.25'] };
  await expect(line(page, 'Credits not used', C).locator('.to-pay-figure')).toHaveText(rs('1750.25')); say('order of the applied', (await read(s.id)).applied.map((a) => a.amount)); await agree(page, s, two, 'after 99.50 on B');
  // A in full: 749.75 is what is open, less than what is left.
  await open(page, C); await expect(amount(page)).toHaveValue('749.75'); await save(page).click(); await done(page);
  await agree(page, s, { owed: '38100.00', overdue: '0.00', week: '39100.50', loose: '-1000.50', bills: { [B]: '39100.50' }, credits: { [C]: '1000.50' }, applied: ['749.75', '99.50', '250.25'] }, 'A settled');
  // The rest on B: the credit goes, the heading takes the keyboard.
  await open(page, C); await expect(amount(page)).toHaveValue('1000.50'); await save(page).click(); await done(page);
  await agree(page, s, { owed: '38100.00', overdue: '0.00', week: '38100.00', loose: '0.00', bills: { [B]: '38100.00' }, credits: {}, applied: ['1000.50', '749.75', '99.50', '250.25'] }, 'used up'); await expect(page.locator('#main h1')).toBeFocused();
  await page.goto(`/accounts/expenses/${tdsBill}`); await expect(main(page)).toContainText(B); say('the TDS bill on its own page', (await main(page).innerText()).replace(/\s+/g, ' ').slice(0, 700));
  // Undone out of order; every figure comes back.
  await visit(page, s); await undo(page, '749.75', A); await expect(page.locator('#main h1')).toBeFocused();
  await agree(page, s, { owed: '38100.00', overdue: '749.75', week: '38100.00', loose: '-749.75', bills: { [A]: '749.75', [B]: '38100.00' }, credits: { [C]: '749.75' }, applied: ['1000.50', '99.50', '250.25'] }, 'one undone');
  await undo(page, '1000.50', B); await undo(page, '250.25', A); await undo(page, '99.50', B); await agree(page, s, before, 'all undone');
  expect((await rows(creditId)).toSorted()).toEqual(['apply 1000.50', 'apply 250.25', 'apply 749.75', 'apply 99.50', 'reverse 1000.50', 'reverse 250.25', 'reverse 749.75', 'reverse 99.50']);
  await page.reload(); await agree(page, s, before, 'after a reload');
});
test('275-2 an advance larger than a bill with TDS: only the 39,200.00 owed can be settled', async ({ page }) => {
  // 40,000.00 less 800.00 TDS = 39,200.00. Advance 45,000.00: owed 39,200 - 45,000 = -5,800.00. Settled, 5,800.00 of the advance is left.
  const s = await supplier(`C tds ${u}`), B = `T-${tag()}`, C = `ADV-${tag()}`; await bill(s, B, 2, '40000', { tds: true }); const creditId = await advance(s, C, 2, '45000');
  const before: Want = { owed: '-5800.00', overdue: '39200.00', week: '0.00', loose: '-45000.00', bills: { [B]: '39200.00' }, credits: { [C]: '45000.00' }, applied: [] };
  await visit(page, s); await agree(page, s, before, 'before'); await expect(line(page, 'Credits not used', C)).toContainText('Advance');
  await open(page, C); await expect(amount(page)).toHaveValue('39200.00'); for (const over of ['39200.01', '40000']) { await amount(page).fill(over); await save(page).click(); await refused(page, 'That is more than is left to pay on a bill.'); }
  expect(await rows(creditId)).toEqual([]); await amount(page).fill('39200'); await save(page).click(); await done(page);
  await agree(page, s, { owed: '-5800.00', overdue: '0.00', week: '0.00', loose: '-5800.00', bills: {}, credits: { [C]: '5800.00' }, applied: ['39200.00'] }, 'settled'); await expect(page.locator('#main h1')).toBeFocused();
  await expect(btn(page, `Apply ${C}`)).toHaveCount(0); await expect(btn(page, 'Register payment')).toHaveCount(0);
  await undo(page, '39200.00', B); await agree(page, s, before, 'undone'); await expect(btn(page, 'Register payment')).toHaveCount(1);
});
test('275-3 pressed twice, Enter twice, and an answer lost: applied once, undone once', async ({ page }) => {
  const s = await supplier(`C double ${u}`), B = `D-${tag()}`, C = `ADV-${tag()}`; await bill(s, B, 1, '300'); const creditId = await advance(s, C, 1, '200');
  await page.route(/\/api\/credit-applications/, async (r) => { await new Promise((d) => setTimeout(d, 700)); await r.continue(); });
  await visit(page, s); await open(page, C); await amount(page).fill('50'); await twice(page, save(page)); await done(page); await page.waitForTimeout(1500); expect(await rows(creditId)).toEqual(['apply 50.00']);
  await open(page, C); await expect(amount(page)).toHaveValue('150.00'); await amount(page).fill('60'); await amount(page).press('Enter'); await page.keyboard.press('Enter'); await done(page); await page.waitForTimeout(1500); expect(await rows(creditId)).toEqual(['apply 50.00', 'apply 60.00']);
  await openUndo(page, '50.00', B); await undoing(page).getByLabel('Reason').fill('Twice'); await twice(page, undoIt(page)); await done(page); await page.waitForTimeout(1500); expect(await rows(creditId)).toEqual(['apply 50.00', 'apply 60.00', 'reverse 50.00']);
  await agree(page, s, { owed: '100.00', overdue: '240.00', week: '0.00', loose: '-140.00', bills: { [B]: '240.00' }, credits: { [C]: '140.00' }, applied: ['60.00'] }, 'after the doubles');
});
test('275-4 two tabs: the second is told, applies nothing more, and a second undo is refused', async ({ page, context }) => {
  const s = await supplier(`C tabs ${u}`), B = `E-${tag()}`, C = `ADV-${tag()}`; await bill(s, B, 1, '500'); const creditId = await advance(s, C, 1, '200'), two = await context.newPage();
  await visit(page, s); await visit(two, s); await open(two, C); await open(page, C); await save(page).click(); await done(page);
  await save(two).click(); await refused(two, 'That is more than is left of the credit.'); say('second tab, dialog', (await applying(two).innerText()).replace(/\s+/g, ' ')); expect(await rows(creditId)).toEqual(['apply 200.00']);
  two.on('dialog', (d) => void d.accept()); await two.keyboard.press('Escape'); await expect(applying(two)).toHaveCount(0);
  await two.reload(); await openUndo(two, '200.00', B); await undo(page, '200.00', B); await undoing(two).getByLabel('Reason').fill('Again'); await undoIt(two).click(); await refused(two, 'That is already reversed.'); expect(await rows(creditId)).toEqual(['apply 200.00', 'reverse 200.00']);
  await two.close();
});
for (const what of ['credit', 'bill'] as const) test(`275-5 the same moment in two tabs, over one ${what}: never more than it holds`, async ({ page, context }) => {
  // One credit of 100.00 for two bills of 100.00; or two credits of 100.00 for one bill of 100.00.
  const s = await supplier(`C same ${what} ${u}`), b = [`F-${tag()}`, `G-${tag()}`], c = [`ADV-${tag()}`, `ADV-${tag()}`], one = what === 'credit';
  await bill(s, b[0]!, 1, '100'); if (one) await bill(s, b[1]!, 1, '100'); const ids = [await advance(s, c[0]!, 1, '100')]; if (!one) ids.push(await advance(s, c[1]!, 1, '100'));
  const two = await context.newPage(); await visit(page, s); await visit(two, s); await open(page, c[0]!); await pick(page, b[0]!); await open(two, one ? c[0]! : c[1]!); await pick(two, one ? b[1]! : b[0]!); await amount(page).fill('100'); await amount(two).fill('100');
  let n = 0, go = () => {}; const both = new Promise<void>((r) => { go = r; }); await context.route(/\/api\/credit-applications$/, async (r) => { n += 1; if (n === 2) go(); await both; await r.continue(); });
  await Promise.all([save(page).click(), save(two).click()]); await expect.poll(async () => (await applying(page).count()) + (await applying(two).count()), { timeout: 20_000 }).toBe(1); await page.waitForTimeout(800);
  expect((await Promise.all(ids.map(rows))).flat()).toEqual(['apply 100.00']); const left = await applying(page).count() === 1 ? page : two; await refused(left, one ? 'That is more than is left of the credit.' : 'That is more than is left to pay on a bill.');
  await page.goto(`/accounts/to-pay/${s.id}`).catch(() => {}); const r = await read(s.id); expect([r.outstanding, r.bills.map((x) => x.open), r.credits.map((x) => x.left)]).toEqual(one ? ['100.00', ['100.00'], []] : ['-100.00', [], ['100.00']]); await two.close();
});
test('275-6 what was typed stays when the page reads itself again', async ({ page }) => {
  const s = await supplier(`C typed ${u}`), B = `H-${tag()}`, C = `ADV-${tag()}`; await bill(s, B, 1, '300'); const creditId = await advance(s, C, 1, '200');
  await visit(page, s); await open(page, C); await amount(page).fill('12.34');
  const r = await read(s.id); await call(api, 'post', '/credit-applications', { creditTable: 'opening_payments', creditId, documentTable: r.bills[0]!.table, documentId: r.bills[0]!.id, amount: '150.00', businessDate: today });
  await page.waitForTimeout(500); const again = page.waitForResponse((x) => x.url().includes(`/api/to-pay/${s.id}`), { timeout: 10_000 }); await page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); });
  await again; await page.waitForTimeout(800); await expect(amount(page)).toHaveValue('12.34'); await expect(page.locator('.to-pay-credits').first().locator('tr', { hasText: C }).locator('.to-pay-figure')).toHaveText(rs('50'));
  await save(page).click(); await done(page); expect(await rows(creditId)).toEqual(['apply 150.00', 'apply 12.34']); await expect(line(page, 'Credits not used', C).locator('.to-pay-figure')).toHaveText(rs('37.66'));
});
});
test.describe('275 lost', () => { test.use({ expectedStatuses: [503] });
test('275-7 the answer lost after it was applied, then pressed again: still once', async ({ page }) => {
  const s = await supplier(`C lost ${u}`), B = `I-${tag()}`, C = `ADV-${tag()}`; await bill(s, B, 1, '300'); const creditId = await advance(s, C, 1, '200'); let n = 0;
  await page.route(/\/api\/credit-applications$/, async (r) => { n += 1; if (n > 1) return r.continue(); await r.fetch(); return r.fulfill({ status: 503, contentType: 'application/json', body: '{"error":{"code":"unavailable","message":"Unavailable","issues":[],"requestId":"x"}}' }); });
  await visit(page, s); await open(page, C); await amount(page).fill('70'); await save(page).click(); await expect(applying(page).getByRole('alert').filter({ hasText: /./ }).first()).toBeVisible({ timeout: 20_000 }); say('lost: says', await applying(page).getByRole('alert').allInnerTexts()); expect(await rows(creditId)).toEqual(['apply 70.00']);
  if (await applying(page).count() > 0) await save(page).click(); await done(page); expect(await rows(creditId)).toEqual(['apply 70.00']); await expect(line(page, 'Open bills', B).locator('.to-pay-figure')).toHaveText(rs('230'));
});
});
test('275-8 the 180-day list: a bill leaves when a credit settles it and is back on undo', async ({ page }) => {
  // 1,000.00 + 18% = 1,180.00, 200 days old.
  const s = await supplier(`C old ${u}`), B = `J-${tag()}`, C = `ADV-${tag()}`; const id = await bill(s, B, 200, '1000', { gst: true }); await advance(s, C, 200, '1180');
  const unpaid = async () => (await call<{ items: { documentId: string; unpaid: string }[] }>(api, 'get', `/gst/returns/gstr3b/unpaid?input=${enc({ asAt: today })}`)).items.find((i) => i.documentId === id)?.unpaid;
  expect(await unpaid()).toBe('1180.00'); await visit(page, s); await open(page, C); await expect(amount(page)).toHaveValue('1180.00'); await amount(page).fill('1000'); await save(page).click(); await done(page); expect(await unpaid()).toBe('180.00');
  await open(page, C); await expect(amount(page)).toHaveValue('180.00'); await save(page).click(); await done(page); expect(await unpaid()).toBeUndefined();
  await agree(page, s, { owed: '0.00', overdue: '0.00', week: '0.00', loose: '0.00', bills: {}, credits: {}, applied: ['180.00', '1000.00'] }, 'all settled'); await undo(page, '180.00', B); expect(await unpaid()).toBe('180.00');
});

/** Two of a part received, one good and one bad, each on its own bill of 1,050.00; the bad one goes back on the later bill, `paid` before that or not. */
async function returned(browser: Browser, baseURL: string, paid: boolean) {
  const s = await supplier(`C return ${paid ? 'paid' : 'open'} ${tag()}`), n = tag(), place = async (code: string, kind: string) => (await call<{ id: string }>(api, 'post', '/stock/locations', { code: `${code}-${n}`, name: `${code} ${n}`, kind })).id;
  const locationId = await place('CS', 'store'), rejectsLocationId = await place('CR', 'rejected');
  const order = await call<{ id: string }>(api, 'post', '/purchasing/orders', { supplierId: s.id, businessDate: today, expectedBy: null, notes: null, lines: [{ itemId, qty: '2.000', rate: '1000.00' }] });
  const asked = await call<{ approvalId: string | null; versionHash: string | null }>(api, 'post', `/purchasing/orders/${order.id}/place`, {});
  if (asked.approvalId !== null) { const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL }); await call(owner.request, 'post', `/approvals/purchase-order/${asked.approvalId}/decision`, { id: asked.approvalId, decision: 'approve', versionHash: asked.versionHash }); await owner.close(); }
  const poLineId = (await call<{ lines: { id: string }[] }>(api, 'get', `/purchasing/orders/${order.id}`)).lines[0]!.id;
  const receipt = await call<{ id: string }>(api, 'post', '/purchasing/receipts', { orderId: order.id, businessDate: today, locationId, rejectsLocationId, supplierRef: null, notes: null, lines: [{ orderLineId: poLineId, received: '2.000' }] });
  const receiptLineId = (await call<{ lines: { id: string }[] }>(api, 'get', `/purchasing/receipts/${receipt.id}`)).lines[0]!.id;
  await call(api, 'post', `/purchasing/receipts/${receipt.id}/post`, { lines: [{ lineId: receiptLineId, batches: [{ batchNo: null, accepted: '1.000', rejected: '1.000' }], rejectReason: 'Dented', serials: [] }] });
  const batchId = (await call<{ lines: { batches: { batchId: string }[] }[] }>(api, 'get', `/purchasing/receipts/${receipt.id}`)).lines[0]!.batches[0]!.batchId;
  const theirs = async (number: string) => { const { id } = await call<{ id: string }>(api, 'post', '/purchasing/bills', { supplierId: s.id, businessDate: today, supplierInvoiceNumber: number, supplierInvoiceDate: today, supplierGstin: s.gstin, statedTotal: '1050.00',
    fileId: await seedReadyFile('purchase_bill'), notes: null, lines: [{ kind: 'goods', poLineId, receiptLineId, qty: '1.000', rate: '1000.00' }] }); await call(api, 'post', `/purchasing/bills/${id}/post`, {}); return id; };
  const GOOD = `GOOD-${n}`, BAD = `BAD-${n}`; const goodId = await theirs(GOOD); const bad = await theirs(BAD);
  if (paid) { const bank = (await call<{ items: { id: string; systemKey: string | null }[] }>(api, 'get', `/accounts?input=${enc({})}`)).items.find((a) => a.systemKey === 'bank')!.id;
    const p = await call<{ id: string }>(api, 'post', '/payments', { kind: 'payment', partyId: s.id, businessDate: today, amount: '1050.00', accountId: bank }); await call(api, 'post', `/payments/${p.id}/allocations`, { id: p.id, businessDate: today, lines: [{ documentTable: 'purchase_bills', documentId: bad, amount: '1050.00' }] }); }
  const back = await call<{ id: string }>(api, 'post', '/purchasing/returns', { supplierId: s.id, businessDate: today, locationId: rejectsLocationId, reason: 'Dented', notes: null, lines: [{ receiptLineId, qty: '1.000', batches: [{ batchId, qty: '1.000' }], serials: [] }] });
  await call(api, 'post', `/purchasing/returns/${back.id}/post`, { id: back.id });
  return { s, GOOD, BAD, returnId: back.id, goodId };
}
const HELD = 'Part of this return’s credit was applied to another bill. Undo that first, on the supplier’s To pay page.';
test.describe('275 returns', () => { test.use({ expectedStatuses: [409, 422] });
const cancelling = (p: Page) => p.getByRole('dialog', { name: 'Cancel this return?' });
const cancelIt = async (p: Page, id: string) => { await p.goto(`/purchases/returns/${id}`); await btn(p, 'Cancel it').click(); await cancelling(p).getByLabel('Reason').fill('Raised in error'); await cancelling(p).getByRole('button', { name: 'Cancel it', exact: true }).click(); };
test('275-9 a return on a bill already paid: all of it unused; not cancelled while on another bill; cancelled after the undo', async ({ page, browser, baseURL }) => {
  // GOOD 1,050 open, BAD 1,050 paid; the return owes us 1,050: nothing owed in all.
  const { s, GOOD, returnId, goodId } = await returned(browser, baseURL!, true), num = (await read(s.id)).credits[0]!.number!;
  const before: Want = { owed: '0.00', overdue: '0.00', week: '1050.00', loose: '-1050.00', bills: { [GOOD]: '1050.00' }, credits: { [num]: '1050.00' }, applied: [] };
  await visit(page, s); await agree(page, s, before, 'before'); await expect(line(page, 'Credits not used', num)).toContainText('Return'); await open(page, num); await amount(page).fill('333.33'); await save(page).click(); await done(page);
  const part: Want = { owed: '0.00', overdue: '0.00', week: '716.67', loose: '-716.67', bills: { [GOOD]: '716.67' }, credits: { [num]: '716.67' }, applied: ['333.33'] }; await agree(page, s, part, 'in part');
  await cancelIt(page, returnId); await expect(cancelling(page).getByText(HELD).first()).toBeVisible(); await expect(cancelling(page)).not.toContainText('Reverse them first'); await btn(page, 'Keep it').click(); await done(page);
  const other = main(page).locator(`h3 ~ ul a[href="/purchases/bills/${goodId}"]`); await expect(other).toHaveText(/./); await expect(main(page)).toContainText(rs('333.33')); say('the return’s page', (await main(page).innerText()).replace(/\s+/g, ' ').slice(-500));
  await other.click(); await expect(main(page)).toContainText(GOOD); await visit(page, s); for (const name of ['Credits not used', 'Credits applied']) await expect.soft(table(page, name).getByRole('link', { name: num, exact: true }), `${name}: the return is linked`).toHaveAttribute('href', `/purchases/returns/${returnId}`); say('the bill’s own page', (await main(page).innerText()).replace(/\s+/g, ' ').slice(0, 900));
  await visit(page, s); await agree(page, s, part, 'after the refused cancel'); await undo(page, '333.33', GOOD); await agree(page, s, before, 'undone');
  await cancelIt(page, returnId); await done(page); await expect(main(page)).toContainText('Raised in error'); await expect(btn(page, 'Cancel it')).toHaveCount(0);
  await visit(page, s); await agree(page, s, { owed: '1050.00', overdue: '0.00', week: '1050.00', loose: '0.00', bills: { [GOOD]: '1050.00' }, credits: {}, applied: [] }, 'cancelled');
});
test('275-10 a return on an open bill applies itself; undone, moved to the other bill, and a cancel of what is only its own', async ({ page, browser, baseURL }) => {
  const a = await returned(browser, baseURL!, false), { s, GOOD, BAD } = a, first = (await read(s.id)).applied[0]!; const num = first.creditNumber!; expect([first.documentNumber, first.amount]).toEqual([BAD, '1050.00']);
  const own: Want = { owed: '1050.00', overdue: '0.00', week: '1050.00', loose: '0.00', bills: { [GOOD]: '1050.00' }, credits: {}, applied: ['1050.00'] };
  await visit(page, s); await agree(page, s, own, 'by itself'); await undo(page, '1050.00', BAD);
  await agree(page, s, { owed: '1050.00', overdue: '0.00', week: '2100.00', loose: '-1050.00', bills: { [GOOD]: '1050.00', [BAD]: '1050.00' }, credits: { [num]: '1050.00' }, applied: [] }, 'taken off its own bill');
  await open(page, num); await pick(page, GOOD); await amount(page).fill('400'); await save(page).click(); await done(page); await open(page, num); await pick(page, BAD); await expect(amount(page)).toHaveValue('650.00'); await save(page).click(); await done(page);
  await agree(page, s, { owed: '1050.00', overdue: '0.00', week: '1050.00', loose: '0.00', bills: { [GOOD]: '650.00', [BAD]: '400.00' }, credits: {}, applied: ['650.00', '400.00'] }, 'over both bills');
  await cancelIt(page, a.returnId); await expect(cancelling(page).getByText(HELD).first()).toBeVisible(); await btn(page, 'Keep it').click(); await visit(page, s); await undo(page, '400.00', GOOD);
  await cancelIt(page, a.returnId); await done(page); await visit(page, s); await agree(page, s, { owed: '2100.00', overdue: '0.00', week: '2100.00', loose: '0.00', bills: { [GOOD]: '1050.00', [BAD]: '1050.00' }, credits: {}, applied: [] }, 'cancelled');
});
test('275-11 the same moment: Apply in one tab, Cancel in the other: only one goes through', async ({ page, context, browser, baseURL }) => {
  const { s, GOOD, returnId } = await returned(browser, baseURL!, true), num = (await read(s.id)).credits[0]!.number!, two = await context.newPage(); await visit(page, s); await open(page, num);
  await two.goto(`/purchases/returns/${returnId}`); await btn(two, 'Cancel it').click(); await cancelling(two).getByLabel('Reason').fill('Raised in error');
  let n = 0, go = () => {}; const both = new Promise<void>((r) => { go = r; }); await context.route(/\/api\/(credit-applications|purchasing\/returns\/[^/]+\/cancel)$/, async (r) => { n += 1; if (n === 2) go(); await both; await r.continue(); });
  await Promise.all([save(page).click(), cancelling(two).getByRole('button', { name: 'Cancel it', exact: true }).click()]); await expect.poll(async () => (await applying(page).count()) + (await cancelling(two).count()), { timeout: 20_000 }).toBe(1); await page.waitForTimeout(800);
  const r = await read(s.id), applied = await applying(page).count() === 0; say('apply and cancel at once', { applied, says: applied ? await cancelling(two).getByRole('alert').allInnerTexts() : await applying(page).getByRole('alert').allInnerTexts() });
  expect([r.outstanding, r.bills.map((b) => b.open), r.credits.length, r.applied.map((x) => x.documentNumber)]).toEqual(applied ? ['0.00', [], 0, [GOOD]] : ['1050.00', ['1050.00'], 0, []]); await two.close();
});
});
test.describe('275 rights', () => { test.use({ storageState: { cookies: [], origins: [] }, expectedStatuses: [403] });
test('275-12 who sees, applies and undoes', async ({ page, baseURL }) => {
  const s = await supplier(`C rights ${u}`), B = `K-${tag()}`, C = `CN-${tag()}`, V = `ADV-${tag()}`; await bill(s, B, 0, '5000'); const creditId = await note(s, C, '1'); await advance(s, V, 0, '77.77'); const r0 = await read(s.id);
  const body = (amt: string) => ({ creditTable: 'supplier_credits', creditId, documentTable: 'expenses', documentId: r0.bills[0]!.id, amount: amt, businessDate: today }); const { id: made } = await call<{ id: string }>(api, 'post', '/credit-applications', body('50.00'));
  const k = u.toLowerCase().replace(/[^a-z]/g, 'x'), base = ['session:read', 'reports:read'], roles: [string, string[]][] = [
    ['readonly', [...base, 'cost:read', 'expenses:read', 'purchasing:read']], ['nocost', [...base, 'payments:write', 'payments:read', 'expenses:read', 'purchasing:read']],
    ['nonumbers', [...base, 'cost:read', 'payments:write', 'payments:read']], ['noreports', ['session:read', 'cost:read', 'payments:write', 'payments:read']]];
  for (const [name, grants] of roles) {
    const key = `c_${name}_${k}`; await seedRole(key, key, grants); await page.context().clearCookies(); const { api: theirs } = await as(page, baseURL!, key); await page.goto(`/accounts/to-pay/${s.id}`);
    if (name === 'noreports') { await expect(main(page)).toContainText('You can’t open this'); await expect(main(page)).not.toContainText(s.name); say('no reports:read sees', (await main(page).innerText()).replace(/\s+/g, ' ')); await theirs.dispose(); continue; }
    await expect(table(page, 'Credits not used')).toBeVisible(); await expect(table(page, 'Credits applied')).toBeVisible(); const text = (await main(page).innerText()).replace(/\s+/g, ' '); say(name, text); const may = name === 'nonumbers';
    await expect(main(page).getByRole('button', { name: /^Apply / })).toHaveCount(may ? 2 : 0); await expect(main(page).getByRole('button', { name: /^Undo / })).toHaveCount(may ? 1 : 0);
    if (name === 'nocost') { const shown = (await Promise.all(['Open bills', 'Credits not used', 'Credits applied'].map((x) => table(page, x).innerText()))).join(' '); expect(shown).not.toMatch(/₹/); expect(shown).toContain('Hidden'); }
    expect(text.includes(C), `${name}: the note’s number`).toBe(name !== 'nonumbers'); expect(text, 'an advance’s number needs nothing more').toContain(V);
    if (name === 'readonly') { const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT']}`, post = (path: string, data: unknown) => theirs.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } }); expect((await post('/credit-applications', body('1.00'))).status()).toBe(403); expect((await post(`/credit-applications/${made}/reverse`, { id: made, businessDate: today, reason: 'x' })).status()).toBe(403); }
    if (may) { const b = main(page).getByRole('button', { name: /^Apply / }).filter({ hasNot: page.getByText(V) }).first(); await b.click(); const words = (await applying(page).innerText()).replace(/\s+/g, ' '); expect(words).not.toContain(C); expect(words).not.toContain(B); await amount(page).fill('10'); await save(page).click(); await done(page); await expect(table(page, 'Credits applied').locator('tbody tr')).toHaveCount(2); }
    await theirs.dispose();
  }
  expect((await read(s.id)).applied.map((x) => x.amount).toSorted()).toEqual(['10.00', '50.00']);
});
});
test('275-13 at 1366, 768, 390 and 320: nothing cut, nothing sideways, readable, both dialogs', async ({ page }) => {
  const s = await supplier(`C Bharat Precision Skateboard Components & Allied Trading Company ${u}`), B = `WWWW/2026-27/MMMMMM-${tag()}`, C = `ADVANCE-BROUGHT-FROM-VYAPAR-2026-${tag()}`, D = `CREDITNOTE/2026-27/${tag()}`;
  await bill(s, B, 3, '9876543.21'); await bill(s, `S-${tag()}`, 0, '12345.60'); await advance(s, C, 2, '1234567.89'); await note(s, D, '99'); await visit(page, s); await open(page, C); await amount(page).fill('1000000.55'); await save(page).click(); await done(page);
  const found: string[] = []; const plain = await supplier(`C plain ${u}`); await bill(plain, `INV/26-27/${tag()}`, 1, '125000'); await advance(plain, `SR/26-27/${tag()}`, 1, '100000.50');
  const at = async (w: number, h: number, name: string) => { await page.setViewportSize({ width: w, height: h }); await page.waitForTimeout(300); for (const x of await wrong(page)) found.push(`${name} ${w}: ${x}`); await expectAccessible(page); };
  for (const [w, h] of [[1366, 768], [768, 1024], [390, 844], [320, 640]] as const) {
    await at(w, h, 'page'); say(`rows at ${w}`, await main(page).locator('.to-pay-credits tbody tr').evaluateAll((es) => es.map((e) => (e as HTMLElement).innerText.replace(/\s+/g, ' '))));
    say(`boxes at ${w}`, await main(page).locator('.to-pay-credits tbody tr').evaluateAll((es) => es.map((e) => [...e.querySelectorAll('td')].map((d) => { const r = d.getBoundingClientRect(); return `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`; }))));
    for (const b of await main(page).locator('.to-pay-credits button').all()) { const box = (await b.boundingBox())!; if (box.height < 24 || box.width < 24) found.push(`a button of ${box.width}x${box.height} at ${w}`); }
    for (const [name, start, end] of [['apply', () => open(page, C), () => save(page)], ['undo', () => openUndo(page, '1000000.55', B), () => undoIt(page)]] as const) { await start(); await at(w, h, name); await end().scrollIntoViewIfNeeded(); const b = (await end().boundingBox())!; if (b.y < 0 || b.y + b.height > h + 1 || b.x < 0 || b.x + b.width > w + 1) found.push(`${name} ${w}: the save is off the screen`);
      await page.keyboard.press('Escape'); await done(page); }
  }
  await page.setViewportSize({ width: 390, height: 844 }); await page.emulateMedia({ colorScheme: 'dark' }); await expectAccessible(page); await page.emulateMedia({ colorScheme: 'light' });
  // Numbers of the usual length, 16 characters.
  const usual: string[] = []; await visit(page, plain); await main(page).getByRole('button', { name: /^Apply / }).click(); await save(page).click(); await done(page);
  for (const w of [390, 320]) { await page.setViewportSize({ width: w, height: 740 }); await page.waitForTimeout(300); usual.push(...(await wrong(page)).map((x) => `${w}: ${x}`)); say(`usual numbers at ${w}`, await main(page).locator('.to-pay-credits td').evaluateAll((es) => es.map((e) => { const q = e.getBoundingClientRect(); return `${(e as HTMLElement).innerText.trim()} ${Math.round(q.left)},${Math.round(q.top)} ${Math.round(q.width)}x${Math.round(q.height)}`; }))); }
  say('layout', { long: found, usual }); expect.soft(usual, 'usual numbers').toEqual([]); expect(found, 'long numbers').toEqual([]);
});
test('275-14 with the keyboard alone, at a desk and on a phone', async ({ page }) => {
  const s = await supplier(`C keys ${u}`), B = `L-${tag()}`, C = `ADV-${tag()}`, asked: string[] = []; await bill(s, B, 1, '300'); const creditId = await advance(s, C, 1, '200'); page.on('dialog', (d) => { asked.push(d.message()); void d.accept(); });
  const name = () => page.evaluate(() => { const e = document.activeElement as HTMLInputElement | null; return e === null ? '' : `${e.getAttribute('aria-label') ?? (e.labels?.[0]?.textContent ?? e.textContent ?? '')}`.trim(); });
  const tabTo = async (want: string) => { for (let i = 0; i < 90; i += 1) { if ((await name()).startsWith(want)) return; await page.keyboard.press('Tab'); } throw new Error(`no Tab reaches ${want}; at ${await name()}`); };
  for (const [w, h] of [[1366, 768], [320, 640]] as const) {
    await page.setViewportSize({ width: w, height: h }); await visit(page, s); await tabTo(`Apply ${C}`); await page.keyboard.press('Enter'); await expect(applying(page)).toBeVisible(); await page.waitForTimeout(300); say(`${w}: the dialog opens on`, await name());
    await page.keyboard.press('Escape'); await done(page); expect(asked, 'nothing typed, nothing asked').toEqual([]); await expect(btn(page, `Apply ${C}`)).toBeFocused(); await page.keyboard.press('Enter'); await tabTo('Amount'); await page.keyboard.press('ControlOrMeta+a'); await page.keyboard.type('80'); await tabTo('Apply it'); await page.keyboard.press('Enter'); await done(page);
    await expect(btn(page, `Apply ${C}`)).toBeFocused(); await page.keyboard.press('Enter'); await expect(amount(page)).toHaveValue('120.00'); await tabTo('Amount'); await page.keyboard.press('Enter'); await done(page); await expect(page.locator('#main h1')).toBeFocused(); await expect(btn(page, `Apply ${C}`)).toHaveCount(0);
    for (const v of ['120.00', '80.00']) { await tabTo(`Undo ${rs(v)}`); await page.keyboard.press('Enter'); await expect(undoing(page)).toBeVisible(); await tabTo('Reason'); await page.keyboard.type('Applied in error'); await tabTo('Reverse the application'); await page.keyboard.press('Enter'); await done(page); await expect(page.locator('#main h1')).toBeFocused(); }
    await expect(page.getByRole('status').filter({ hasText: 'Application reversed' }).first()).toBeAttached();
  }
  expect(await rows(creditId)).toHaveLength(8); expect((await read(s.id)).credits[0]!.left).toBe('200.00');
});
test.describe('275 twice', () => { test.use({ expectedStatuses: [409, 422] });
test('275-15 paid from two tabs at once: "paid twice" only where it was; a bill settled by a credit; a part', async ({ page, context }) => {
  const pay = (p: Page) => p.getByRole('dialog', { name: 'Register payment' }), start = async (p: Page, s: Supplier) => { await visit(p, s); await btn(p, 'Register payment').click(); const from = pay(p).getByLabel('Money account'); await expect(from.locator('option', { hasText: /bank/i }).first()).toBeAttached(); await from.selectOption({ label: (await from.locator('option', { hasText: /bank/i }).first().textContent())! }); };
  const go = (p: Page) => pay(p).getByRole('button', { name: 'Register payment', exact: true }), s = await supplier(`C twice ${u}`), B = `N-${tag()}`; await bill(s, B, 1, '70'); const two = await context.newPage(); await start(page, s); await start(two, s);
  let n = 0, free = () => {}; const both = new Promise<void>((r) => { free = r; }); await context.route(/\/api\/payments$/, async (r) => { if (r.request().method() !== 'POST') return r.continue(); n += 1; if (n === 2) free(); await both; return r.continue(); });
  await Promise.all([go(page).click(), go(two).click()]); await done(page); await done(two); await page.waitForTimeout(1500); const said = [await main(page).getByRole('alert').allInnerTexts(), await main(two).getByRole('alert').allInnerTexts()]; say('two payments at once', said);
  expect(said.flat().filter((x) => x.includes('If it was paid twice by mistake, cancel this payment.'))).toHaveLength(1); await context.unroute(/\/api\/payments$/);
  // A credit takes 25.00 of 70.00 between the payment and its apply: 45.00 is still owed, so it isn't said.
  const t = await supplier(`C part paid ${u}`), P = `O-${tag()}`, C = `ADV-${tag()}`; await bill(t, P, 1, '70'); const creditId = await advance(t, C, 1, '25'), b = (await read(t.id)).bills[0]!; await start(page, t);
  await page.route(/\/api\/payments\/[^/]+\/allocations$/, async (r) => { await call(api, 'post', '/credit-applications', { creditTable: 'opening_payments', creditId, documentTable: b.table, documentId: b.id, amount: '25.00', businessDate: today }); await r.continue(); });
  await go(page).click(); const told = main(page).getByRole('alert').filter({ hasText: 'none of it was applied' }); await expect(told).toBeVisible({ timeout: 20_000 }); await expect(told).not.toContainText('paid twice'); say('a part', await told.allInnerTexts()); expect((await read(t.id)).bills[0]!.open).toBe('45.00'); await two.close();
});
});
// An amount of nothing, or below it, is the person's mistake and never a fault of the server's: a credit and an ordinary payment alike.
test.describe('275 nothing', () => { test.use({ expectedStatuses: [400, 409, 422] });
test('275-16 0 and -5: refused in words, on the screen and by the server, and nothing stored', async ({ page }) => {
  const s = await supplier(`C nothing ${u}`), B = `Q-${tag()}`, C = `ADV-${tag()}`; await bill(s, B, 1, '300'); const creditId = await advance(s, C, 1, '200'), b = (await read(s.id)).bills[0]!;
  const bank = (await call<{ items: { id: string; systemKey: string | null }[] }>(api, 'get', `/accounts?input=${enc({})}`)).items.find((a) => a.systemKey === 'bank')!.id;
  const { id } = await call<{ id: string }>(api, 'post', '/payments', { kind: 'payment', partyId: s.id, businessDate: today, amount: '100.00', accountId: bank }), origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT']}`;
  for (const v of ['0', '0.00', '-5']) for (const [what, path, data] of [['credit', '/credit-applications', { creditTable: 'opening_payments', creditId, documentTable: b.table, documentId: b.id, amount: v, businessDate: today }],
    ['payment', `/payments/${id}/allocations`, { id, businessDate: today, lines: [{ documentTable: b.table, documentId: b.id, amount: v }] }]] as const) {
    const res = await api.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } }); say(`${what} of ${v}`, [res.status(), (await res.text()).slice(0, 250)]); expect.soft([400, 409, 422], `the server on a ${what} of ${v}`).toContain(res.status()); }
  await page.goto(`/accounts/payments/${id}`); await btn(page, 'Apply to bills').click(); const box = page.getByLabel(new RegExp(`^Apply to ${B}`));
  for (const v of ['0', '-5']) { await box.fill(v); await btn(page, 'Apply it').click(); await expect.soft(page.getByRole('dialog').getByText(/more than 0|at least one bill/i).first(), `a payment of ${v} on the screen`).toBeVisible(); say(`payment form, ${v}`, await page.getByRole('dialog').locator('.kit-field-error, [role=alert]').allInnerTexts()); }
  expect(await rows(creditId)).toEqual([]); expect(await sql('select 1 from radcore.payment_allocations where payment_id = $1', [id])).toEqual([]); expect((await read(s.id)).bills[0]!.open).toBe('300.00');
});
});
