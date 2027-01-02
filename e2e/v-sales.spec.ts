// Test round only, never merged (RAD-278, #1056, D-060, D-042, D-083): the sales dashboard's figures move by exactly what is invoiced, credited and cancelled. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { inMore } from './more.ts';
import { apiSession, changePerson, seedOwnScope, seedPerson, seedRole, stateFor } from './people.ts';
import { seedMonthSales, type MonthSale } from './seed-month.ts';
import { openYearFor } from './seed-stock.ts';

test.use({ storageState: stateFor('admin'), actionTimeout: 20_000 });
test.describe.configure({ mode: 'serial', timeout: 240_000 });
const R = randomUUID().slice(0, 6).toUpperCase(), today = indiaDate(new Date());
const back = (n: number, day: string) => { const d = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1 - n, 1)); return `${d.toISOString().slice(0, 7)}-${day}`; };
const NOW = today.slice(0, 7), OLD = back(6, '10'), QUIET = back(2, '15'); // OLD is before the six months shown; QUIET's month has no invoice
const month = (d: string) => new Intl.DateTimeFormat('en-IN', { month: 'short', timeZone: 'UTC' }).format(new Date(`${d.slice(0, 7)}-01T00:00:00Z`));
const N = (what: string, v: unknown) => console.log(`VS ${test.info().project.name} ${what} => ${JSON.stringify(v)}`), q = (v: unknown) => encodeURIComponent(JSON.stringify(v));
const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`, cents = (s: string | null | undefined) => Math.round(Number((s ?? '').replace(/[^0-9.-]/g, '')) * 100), rs = (n: number) => Math.round(n * 100);
const raw = (r: APIRequestContext, path: string, data: unknown) => r.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } });
async function api<T>(r: APIRequestContext, path: string, data: unknown): Promise<T> { const res = await raw(r, path, data); expect(res.status(), `${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
async function get<T>(r: APIRequestContext, path: string, input: object): Promise<T> { const res = await r.get(`/api${path}?input=${q(input)}`); expect(res.status(), `${path}: ${await res.text()}`).toBe(200); return (await res.json()) as T; }
type Tile = { sales: number; invoiced: number; credited: number; count: number };
type Seen = { month: Tile; six: Tile; now: number[]; quiet: number[] };
const COLS = ['Month', 'Not paid', 'Partially paid', 'Paid', 'Reversed', 'Invoiced', 'Credit notes', 'Sales'];
/** Every figure on the sales dashboard, in paise, and that they agree with each other, with the bars and with the lists behind them. */
async function look(page: Page, lists = true): Promise<Seen> {
  await page.goto('/dashboard/sales');
  const tile = async (label: string): Promise<Tile> => {
    const card = page.locator('.dash-kpi').filter({ has: page.getByText(label, { exact: true }) }), link = card.getByRole('link', { name: /^Invoiced / }); await expect(link).toBeVisible(); const text = (await card.innerText()).replace(/\s+/g, ' ');
    return { sales: cents(await card.locator('.dash-kpi-value').textContent()), invoiced: cents(await link.textContent()), credited: cents(/credit notes ([^ ]+)/.exec(text)![1]), count: Number(/(\d+) invoices?\b/.exec(text)![1]) };
  };
  const m = await tile(`Sales, ${month(today)}`), six = await tile('Sales, last 6 months'), table = page.getByRole('table', { name: 'Invoices by payment status' });
  const cells = await table.locator('tr').evaluateAll((rows) => rows.map((r) => [...r.children].map((c) => c.textContent ?? ''))), rows = cells.slice(1).map((r) => r.slice(1).map(cents));
  expect(rows).toHaveLength(6); const at = (d: string) => { const i = cells.findIndex((r) => r[0]!.startsWith(month(d))); expect(i, `the row of ${d}`).toBeGreaterThan(0); return rows[i - 1]!; };
  for (const [i, r] of rows.entries()) { expect(r[6], `row ${i}: sales is invoiced less credit notes`).toBe(r[4]! - r[5]!); expect(r[0]! + r[1]! + r[2]! + r[3]!, `row ${i}: the parts add up to sales`).toBe(r[6]); }
  const add = (c: number) => rows.reduce((s, r) => s + r[c]!, 0); expect([m.invoiced, m.credited, m.sales]).toEqual(at(today).slice(4)); expect([six.invoiced, six.credited, six.sales]).toEqual([add(4), add(5), add(6)]);
  // The bars: each part's width is its share of the longest bar, parts below zero left out.
  const most = Math.max(...rows.map((r) => r.slice(0, 4).reduce((s, v) => s + Math.max(v, 0), 0))), want = rows.flatMap((r) => r.slice(0, 4).filter((v) => v > 0).map((v) => (v / most) * 284));
  const drawn = await page.locator('.dash-chart svg rect').evaluateAll((all) => all.map((x) => Number(x.getAttribute('width')))); expect(drawn).toHaveLength(want.length); for (const [i, w] of want.entries()) expect(drawn[i]!, `bar ${i}`).toBeCloseTo(w, 0);
  expect(cells[0]!.length).toBe(COLS.length); const seen: Seen = { month: m, six, now: at(today), quiet: at(QUIET) };
  if (lists) for (const [label, of] of [[`Sales, ${month(today)}`, m], ['Sales, last 6 months', six]] as const) {
    await page.goto('/dashboard/sales'); await page.locator('.dash-kpi').filter({ has: page.getByText(label, { exact: true }) }).getByRole('link', { name: /^Invoiced / }).click(); await expect(page).toHaveURL(/status=posted/);
    await expect.poll(async () => (await page.locator('tfoot').count()) === 0 ? 0 : cents((await page.locator('tfoot').innerText()).replace(/^[^₹]*/, '')), `${label}: the list it opens`).toBe(of.invoiced);
  }
  return seen;
}
const moved = (a: Seen, b: Seen) => ({ month: (['sales', 'invoiced', 'credited', 'count'] as const).map((k) => b.month[k] - a.month[k]), six: (['sales', 'invoiced', 'credited', 'count'] as const).map((k) => b.six[k] - a.six[k]), now: b.now.map((v, i) => v - a.now[i]!), quiet: b.quiet.map((v, i) => v - a.quiet[i]!) });
const ZERO = [0, 0, 0, 0, 0, 0, 0], idOf = async (r: APIRequestContext, s: MonthSale) => (await get<{ items: { id: string; number: string | null }[] }>(r, '/sales/invoices', { filter: { partyId: s.partyId }, limit: 20 })).items.find((i) => i.number === s.number)!.id;
async function asOwner<T>(browser: Browser, baseURL: string, fn: (o: APIRequestContext) => Promise<T>) { const c = await browser.newContext({ storageState: stateFor('owner'), baseURL }); try { return await fn(c.request); } finally { await c.close(); } }
async function approve(browser: Browser, baseURL: string, id: string) {
  await asOwner(browser, baseURL, async (o) => { const { items } = await get<{ items: { id: string; recordId: string }[] }>(o, '/approvals/credit-note', { filter: {}, limit: 100 }), ask = items.find((p) => p.recordId === id)!.id, { versionHash } = await get<{ versionHash: string }>(o, `/approvals/credit-note/${ask}`, { id: ask }); await api(o, `/approvals/credit-note/${ask}/decision`, { id: ask, decision: 'approve', versionHash }); });
}
/** A credit note by value, written, sent and approved. */
async function credit(r: APIRequestContext, browser: Browser, baseURL: string, invoiceId: string, taxable: string, businessDate: string) {
  const inv = await get<{ lines: { id: string }[] }>(r, `/sales/invoices/${invoiceId}`, { id: invoiceId }), { id } = await api<{ id: string }>(r, '/sales/credit-notes', { invoiceId, kind: 'value', businessDate, locationId: null, reason: 'E2E: credited', refund: null, lines: [{ invoiceLineId: inv.lines[0]!.id, taxable }] });
  await api(r, `/sales/credit-notes/${id}/approval`, { id }); await approve(browser, baseURL, id); return id;
}
let old: MonthSale, sold: [MonthSale, MonthSale], start: Seen, last: Seen, bigNote = '';

test.beforeAll(async () => { test.setTimeout(180_000); await openYearFor(today); await openYearFor(OLD); await seedMonthSales(today, ['5000', '3000'], `A${R}`); [old] = await seedMonthSales(OLD, ['100000', '1000'], `B${R}`); });

test('s1 two invoices posted add exactly their totals', async ({ page }) => {
  start = await look(page); N('before', start); sold = await seedMonthSales(today, ['20000', '10000'], `C${R}`); expect(sold.map((s) => cents(s.total))).toEqual([rs(23600), rs(11800)]);
  last = await look(page); const d = moved(start, last); N('after two invoices', d); expect(d).toEqual({ month: [rs(35400), rs(35400), 0, 2], six: [rs(35400), rs(35400), 0, 2], now: [rs(35400), 0, 0, 0, rs(35400), 0, rs(35400)], quiet: ZERO });
});
test.describe('refusals', () => { test.use({ expectedStatuses: [400, 422] });
  test('s2 a credit note for nothing is refused on the screen and by the server', async ({ page, request }) => {
    const id = await idOf(request, sold[0]), line = (await get<{ lines: { id: string }[] }>(request, `/sales/invoices/${id}`, { id })).lines[0]!.id;
    await page.goto('/sales/credit-notes/new'); await page.getByRole('combobox', { name: 'Invoice', exact: true }).fill(sold[0].number); await page.getByRole('option', { name: sold[0].number }).click(); await page.getByRole('button', { name: 'Add its lines', exact: true }).click(); await page.getByLabel('Reason').fill('E2E: nothing');
    const box = page.getByLabel('Taxable value to credit'), save = page.getByRole('button', { name: 'Save the credit note', exact: true }); await box.fill('0'); await save.click(); await expect(box).toHaveAttribute('aria-invalid', 'true'); await expect(page).toHaveURL(/credit-notes\/new/); N('0 on the screen says', (await page.locator('form').innerText()).split('\n').filter((s) => /more than 0|refus|check/i.test(s))); await expect(page.getByText('Enter more than 0, or leave it empty').first()).toBeVisible();
    const input = { invoiceId: id, businessDate: today, reason: 'E2E: nothing', refund: null }, codes: Record<string, unknown> = {};
    for (const v of ['0', '0.00', '0.0']) { const res = await raw(request, '/sales/credit-notes', { ...input, kind: 'value', locationId: null, lines: [{ invoiceLineId: line, taxable: v }] }); codes[v] = [res.status(), ((await res.json()) as { code: string }).code]; expect(res.status(), v).toBeGreaterThanOrEqual(400); expect(res.status(), v).toBeLessThan(500); }
    const { items } = await get<{ items: { id: string }[] }>(request, '/stock/locations', { filter: {}, limit: 5 }), goods = await raw(request, '/sales/credit-notes', { ...input, kind: 'goods', locationId: items[0]!.id, lines: [{ invoiceLineId: line, qty: '0', batches: [] }] }); codes['goods 0'] = [goods.status(), ((await goods.json()) as { code: string }).code]; expect(goods.status()).toBeGreaterThanOrEqual(400); expect(goods.status()).toBeLessThan(500); N('server', codes);
    expect(moved(last, await look(page, false))).toEqual({ month: [0, 0, 0, 0], six: [0, 0, 0, 0], now: ZERO, quiet: ZERO });
  });
});
test('s3 crediting part of an invoice takes exactly that off, once it is approved', async ({ page, browser, baseURL }) => {
  await page.goto('/sales/credit-notes/new'); await page.getByRole('combobox', { name: 'Invoice', exact: true }).fill(sold[0].number); await page.getByRole('option', { name: sold[0].number }).click(); await page.getByRole('button', { name: 'Add its lines', exact: true }).click(); await page.getByLabel('Reason').fill('E2E: part credited');
  await page.getByLabel('Taxable value to credit').fill('1000'); await page.getByRole('button', { name: 'Save the credit note', exact: true }).click(); await expect(page).toHaveURL(/\/sales\/credit-notes\/[0-9a-f-]{36}$/); const id = new URL(page.url()).pathname.split('/').at(-1)!;
  await page.getByRole('button', { name: 'Send for approval', exact: true }).click(); await page.getByRole('dialog').getByRole('button', { name: 'Send for approval' }).click(); await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(moved(last, await look(page, false)), 'a note waiting changes nothing').toEqual({ month: [0, 0, 0, 0], six: [0, 0, 0, 0], now: ZERO, quiet: ZERO });
  await approve(browser, baseURL!, id); const next = await look(page), d = moved(last, next); N('after crediting 1,180.00', d); expect(d.month).toEqual([-rs(1180), 0, rs(1180), 0]); expect(d.six).toEqual([-rs(1180), 0, rs(1180), 0]); expect(d.now).toEqual([-rs(23600), rs(22420), 0, 0, 0, rs(1180), -rs(1180)]); expect(d.quiet).toEqual(ZERO); last = next;
});
test('s4 cancelling the other invoice takes exactly it off, and the invoice list stops adding it', async ({ page, request }) => {
  await page.goto(`/sales/invoices/${await idOf(request, sold[1])}`); await inMore(page, 'Cancel the invoice'); const dialog = page.getByRole('dialog'); await dialog.getByLabel('Reason').fill('E2E: cancelled'); await dialog.getByRole('button', { name: 'Cancel the invoice', exact: true }).click(); await expect(dialog).toHaveCount(0);
  const next = await look(page), d = moved(last, next); N('after cancelling 11,800.00', d); expect(d).toEqual({ month: [-rs(11800), -rs(11800), 0, -1], six: [-rs(11800), -rs(11800), 0, -1], now: [-rs(11800), 0, 0, 0, -rs(11800), 0, -rs(11800)], quiet: ZERO }); last = next;
  await page.goto(`/sales/invoices?from=${NOW}-01&to=${today}`); await expect(page.getByRole('row').filter({ hasText: sold[1].number })).toContainText('Cancelled'); await expect.poll(async () => cents((await page.locator('tfoot').innerText()).replace(/^[^₹]*/, '')), 'the unfiltered list, cancelled row shown').toBe(next.month.invoiced);
});
test('s5 a month and a day with only a credit note are below zero', async ({ page, request, browser, baseURL }) => {
  await credit(request, browser, baseURL!, await idOf(request, old), '2000', QUIET); const next = await look(page), d = moved(last, next); N('after a note of 2,360.00 alone in its month', { d, quiet: next.quiet });
  expect(d.month).toEqual([0, 0, 0, 0]); expect(d.six).toEqual([-rs(2360), 0, rs(2360), 0]); expect(next.quiet.slice(4)).toEqual([0, rs(2360), -rs(2360)]); expect(next.quiet.slice(0, 4).filter((v) => v !== 0), 'one part is below zero').toEqual([-rs(2360)]); await page.goto('/dashboard/sales'); await expect(page.getByRole('table', { name: 'Invoices by payment status' }).getByRole('row').filter({ hasText: month(QUIET) })).toContainText('2,360.00'); await expect(page.getByRole('alert').filter({ hasText: /./ })).toHaveCount(0); expect(d.now).toEqual(ZERO); last = next;
  const day = await get<{ months: { month: string; total: string; credited: string; count: number }[]; total: string; credited: string; count: number }>(request, '/sales/dashboard', { dates: { from: QUIET, to: QUIET } }); N('that day alone', day); expect([day.total, day.credited, day.count, day.months.length]).toEqual(['0.00', '2360.00', 0, 1]);
});
test('s6 a headline below zero reads and fits on a phone', async ({ page, request, browser, baseURL }) => {
  bigNote = await credit(request, browser, baseURL!, await idOf(request, old), '90000', today); const next = await look(page), d = moved(last, next); N('after crediting 1,06,200.00 today', { d, month: next.month }); expect(d.month).toEqual([-rs(106200), 0, rs(106200), 0]); expect(d.now.slice(4)).toEqual([0, rs(106200), -rs(106200)]); expect(next.month.sales).toBeLessThan(0); last = next;
  for (const width of [768, 390, 320]) {
    await page.setViewportSize({ width, height: 844 }); await page.goto('/dashboard/sales'); await expect(page.getByRole('link', { name: /^Invoiced / }).first()).toBeVisible(); expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `at ${width}`).toBeLessThanOrEqual(0);
    const out = await page.locator('.dash-kpi, .dash-kpi *, .dash-chart, .dash-svg').evaluateAll((all) => all.filter((x) => { const b = x.getBoundingClientRect(), c = x.closest('.dash-card')!.getBoundingClientRect(); return b.width > 0 && (b.right > c.right + 1 || b.left < c.left - 1); }).map((x) => x.textContent)); expect(out, `past its card at ${width}`).toEqual([]);
    N(`tiles at ${width}`, (await page.locator('.dash-kpi').allInnerTexts()).map((s) => s.replace(/\s+/g, ' '))); await expectAccessible(page);
  }
});
test('s7 undoing that note puts the figures back', async ({ page, request }) => {
  const note = await get<{ applications: { id: string }[] }>(request, `/sales/credit-notes/${bigNote}`, { id: bigNote }); for (const a of note.applications) await api(request, `/credit-applications/${a.id}/reverse`, { id: a.id, businessDate: today, reason: 'E2E: undone' });
  const half = await look(page, false); expect(moved(last, half).month, 'still posted, so still taken off').toEqual([0, 0, 0, 0]); await api(request, `/sales/credit-notes/${bigNote}/cancel`, { id: bigNote, businessDate: today, reason: 'E2E: undone' });
  const next = await look(page), d = moved(last, next); N('after cancelling the note', d); expect(d.month).toEqual([rs(106200), 0, -rs(106200), 0]); expect(d.now.slice(4)).toEqual([0, -rs(106200), rs(106200)]);
});
test('s8 a seller who sees only their own sees no part of it', async ({ page, baseURL }) => {
  await seedRole('vs_seller', 'E2E own sales', ['session:read', 'sales:read']); await seedOwnScope('vs_seller', 'sales:read'); const a = await apiSession(baseURL!, (await seedPerson('vs_seller', { name: `E2E Seller ${R}` })).email); await changePerson(page, (await a.storageState()).cookies); await a.dispose();
  const seen = await look(page, false); N('seller', seen); expect(seen).toEqual({ month: { sales: 0, invoiced: 0, credited: 0, count: 0 }, six: { sales: 0, invoiced: 0, credited: 0, count: 0 }, now: ZERO, quiet: ZERO });
});
