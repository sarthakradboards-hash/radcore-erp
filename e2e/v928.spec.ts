// Test round only, never merged (RAD-277, #928): a failed read says so, offers Try again, keeps what was typed and keeps the keyboard's place. Made-up data.
import { randomBytes, randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { call, enc, main, today } from './o3.ts';
import { approve, behind, ids, item, seed } from './o250.ts';
import { seedReadyFile, stateFor } from './people.ts';

test.use({ storageState: stateFor('admin'), expectedStatuses: [403, 404, 500], actionTimeout: 20_000, viewport: { width: 320, height: 720 } });
const N = (what: string, v: unknown) => console.log(`V928 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const REFUSED = 'You can’t see this. Ask an admin if you need to.', DOWN = 'RadCore could not answer. Try again, and if it keeps happening, tell your admin.', OFF = 'RadCore could not be reached. Check the connection, then try again.';
const GONE = 'e2e0e2e0-0000-4000-8000-000000000928', u = randomUUID().slice(0, 6).toUpperCase();
const made = { bank: '', job: '', receipt: '' };
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(300_000); await seed(browser, baseURL!);
  await behind(browser, baseURL!, async (a, o) => {
    const chart = await call<{ items: { id: string; systemKey: string | null }[] }>(a, 'get', `/accounts?input=${enc({})}`), parentId = chart.items.find((x) => x.systemKey === 'bank')!.id;
    for (const n of ['one', 'two']) made.bank = (await call<{ id: string }>(a, 'post', '/accounts', { name: `V928 bank ${n} ${u}`, parentId })).id;
    const po = (await call<{ id: string }>(a, 'post', '/purchasing/orders', { supplierId: ids.supplier, businessDate: today, expectedBy: null, notes: null, lines: [{ itemId: item('bought').id, qty: '4', rate: '30' }] })).id;
    const placed = await call<{ approvalId?: string | null }>(a, 'post', `/purchasing/orders/${po}/place`, { id: po }); if (placed.approvalId) await approve(o, 'purchase-order', po);
    const lineId = (await call<{ lines: { id: string }[] }>(a, 'get', `/purchasing/orders/${po}?input=${enc({ id: po })}`)).lines[0]!.id;
    made.receipt = (await call<{ id: string }>(a, 'post', '/purchasing/receipts', { orderId: po, businessDate: today, locationId: ids.store, rejectsLocationId: ids.rejects, supplierRef: null, notes: null, lines: [{ orderLineId: lineId, received: '2' }] })).id;
    const { id: typeId } = await call<{ id: string }>(a, 'post', '/service/product-types', { name: `V928 type ${u}` }), itemId = item('plain').id;
    await call(a, 'put', `/service/models/${itemId}`, { productTypeId: typeId, warrantyMonths: 12 });
    made.job = (await call<{ id: string }>(a, 'post', '/jobs', { partyId: null, customer: { phone: `9${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`, name: 'Asha Rao', email: null, pincode: '411001', city: 'Pune' }, itemId,
      modelText: null, productTypeId: null, serialNo: `V928-${u}`, colour: null, issue: 'Will not start', note: null, itemsLeft: [], warranty: 'non_warranty', warrantyReason: null, photoIds: [],
      customerSignatureId: await seedReadyFile('job_signature'), receiverSignatureId: await seedReadyFile('job_signature') })).id;
  });
});
type Mode = 'open' | 'refused' | 'down' | 'off';
/** Only the reads whose address fits fail, in the way asked; the rest of the page is real. */
async function fail(page: Page, what: RegExp) {
  await page.unrouteAll({ behavior: 'ignoreErrors' }); const g = { mode: 'open' as Mode, failed: 0 };
  await page.route((x) => what.test(x.pathname), async (r) => {
    if (g.mode === 'open' || r.request().method() !== 'GET') return r.fallback();
    g.failed += 1; if (g.mode === 'off') return r.abort('aborted');
    return r.fulfill(g.mode === 'down' ? { status: 500, json: { code: 'internal', message: 'boom purchasing:read', issues: [], requestId: 'x' } } : { status: 403, json: { code: 'forbidden', message: 'needs sales:read', issues: [], requestId: 'x' } });
  });
  return g;
}
const again = (p: Page) => main(p).getByRole('button', { name: 'Try again' }).filter({ visible: true });
const sideways = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const settled = async (p: Page) => { await expect(main(p).locator('h1').first()).toBeVisible({ timeout: 20_000 }); await p.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined); };
const place = (p: Page) => p.evaluate(() => { const e = document.activeElement; return { inside: e?.closest('main') !== null && e !== document.body, tag: `${e?.tagName}#${e?.id ?? ''}` }; });
const plain = async (p: Page, at: string) => { const text = await main(p).innerText(); expect(text, at).not.toMatch(/boom|needs sales:read|Something went wrong/); expect(await sideways(p), at).toBeLessThanOrEqual(0); };
/** Try again by keyboard: while it still fails the button comes back and the place is kept; then the read comes. */
async function retry(p: Page, g: { mode: Mode; failed: number }, at: string) {
  const before = g.failed; await again(p).first().focus(); await p.keyboard.press('Enter'); await expect.poll(() => g.failed, { timeout: 20_000 }).toBeGreaterThanOrEqual(before + 3); await expect(again(p), at).toHaveCount(1); expect((await place(p)).inside, `${at}: place kept while it still fails`).toBe(true);
  g.mode = 'open'; await again(p).focus(); await p.keyboard.press('Enter'); await expect(again(p), at).toHaveCount(0, { timeout: 20_000 }); const where = await place(p); expect(where.inside, `${at}: place kept once it came`).toBe(true); return where.tag;
}
const screens: [string, RegExp][] = [['/accounts/bank', /^\/api\/money-accounts$/], ['/accounts/bank/reconciliation', /^\/api\/money-accounts$/], ['/accounts/payments/new', /^\/api\/money-accounts$/], ['/accounts/transfers/new', /^\/api\/money-accounts$/], ['/hr/hiring', /^\/api\/hr\/openings$/], ['/account/sessions', /^\/api\/me\/sessions$/]];
for (const [path, api] of screens) test(`928-1 ${path}: refused, down, not reached, then Try again by keyboard`, async ({ page }) => {
  test.setTimeout(180_000); const g = await fail(page, api);
  for (const [mode, words] of [['refused', null], ['down', DOWN], ['off', OFF]] as const) {
    g.mode = mode; await page.goto(path); const said = main(page).getByRole('alert').filter({ hasText: /\S/ }).first(); await expect(said, mode).toBeVisible({ timeout: 20_000 }); await expect(main(page).getByRole('heading', { level: 1 })).toHaveCount(1);
    N(`${path} ${mode}`, await said.innerText()); await plain(page, `${path} ${mode}`); await expectAccessible(page);
    if (words === null) { await expect(again(page)).toHaveCount(0); await expect(main(page)).not.toContainText(/could not (answer|be reached)/); }
    else { await expect(said).toContainText(words); await expect(again(page)).toHaveCount(1); await expect(main(page)).not.toContainText(/permission|shown to you|can’t see|no openings/i); }
  }
  g.mode = 'down'; await page.goto(path); await expect(again(page)).toHaveCount(1, { timeout: 20_000 }); N(`${path} place after`, await retry(page, g, path)); await settled(page); await plain(page, path); await expectAccessible(page);
});
test('928-2 job card: the card, its tabs, and a job that is not there', async ({ page }) => {
  test.setTimeout(300_000); const path = `/workshop/jobs/${made.job}`; let g = await fail(page, new RegExp(`^/api/jobs/${made.job}$`));
  for (const [mode, words] of [['refused', REFUSED], ['down', DOWN], ['off', OFF]] as const) { g.mode = mode; await page.goto(path); await expect(main(page).getByRole('alert').first()).toContainText(words, { timeout: 20_000 }); await expect(main(page).getByRole('heading', { level: 1 })).toHaveCount(1); await expect(again(page)).toHaveCount(mode === 'refused' ? 0 : 1); await plain(page, mode); await expectAccessible(page); }
  N('job card place after', await retry(page, g, 'job card')); await expect(main(page).getByRole('tab', { name: 'Checklist' })).toBeVisible();
  // A minute's refresh that fails leaves the card as it was.
  g.mode = 'down'; g.failed = 0; await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange'))); await expect.poll(() => g.failed, { timeout: 20_000 }).toBeGreaterThanOrEqual(3); await page.waitForTimeout(700); await expect(main(page).getByRole('tab', { name: 'Checklist' })).toBeVisible(); await expect(again(page)).toHaveCount(0);
  for (const [tab, api] of [['Checklist', 'work'], ['Parts', '(work|parts|supply)'], ['Diagnosis', 'work'], ['Estimate', 'estimate']] as const) {
    g = await fail(page, new RegExp(`^/api/jobs/${made.job}/${api}$`));
    for (const mode of ['refused', 'down'] as const) {
      g.mode = mode; await page.goto(path); await main(page).getByRole('tab', { name: tab, exact: true }).click(); const panel = main(page).getByRole('tabpanel'); await expect(panel.getByRole('alert').first(), `${tab} ${mode}`).toContainText(mode === 'refused' ? REFUSED : DOWN, { timeout: 20_000 });
      N(`${tab} ${mode}`, { said: await panel.getByRole('alert').allInnerTexts(), again: await again(page).count() }); await plain(page, `${tab} ${mode}`); await expectAccessible(page);
      if (mode === 'refused') await expect(again(page)).toHaveCount(0); else expect(await again(page).count()).toBeGreaterThan(0);
    }
    g.mode = 'open'; for (let n = 0; n < 4 && await again(page).count() > 0; n += 1) { const left = await again(page).count(); await again(page).first().focus(); await page.keyboard.press('Enter'); await expect.poll(() => again(page).count(), { timeout: 20_000 }).toBeLessThan(left); expect((await place(page)).inside, tab).toBe(true); }
    await expect(main(page).getByRole('tab', { name: tab, exact: true })).toHaveAttribute('aria-selected', 'true'); await expect(main(page).getByRole('tabpanel')).not.toContainText(DOWN); N(`${tab} place after`, (await place(page)).tag);
  }
  await page.unrouteAll({ behavior: 'ignoreErrors' }); await page.goto(`/workshop/jobs/${GONE}`); await expect(main(page)).toContainText('There is no such job', { timeout: 20_000 }); await expect(main(page).getByRole('heading', { level: 1 })).toHaveCount(1); N('no such job', await main(page).innerText()); await plain(page, 'no such job'); await expectAccessible(page);
  await main(page).locator('.page-state-action').getByRole('link').first().click(); await expect.poll(() => new URL(page.url()).pathname).toBe('/workshop/jobs');
});
const forms: [string, () => string, RegExp | (() => RegExp), string][] = [
  ['a journal entry', () => '/accounts/journal/new', /^\/api\/accounts$/, 'textarea'],
  ['the goods check', () => `/purchases/receipts/${made.receipt}/qc`, () => new RegExp(`^/api/purchasing/receipts/${made.receipt}$`), 'input[name="lines.0.batches.0.batchNo"]'],
  ['an item', () => `/admin/items/${item('plain').id}`, () => new RegExp(`^/api/items/${item('plain').id}$`), 'input[name="name"]'],
  ['a party', () => `/admin/parties/${ids.buyer}`, () => new RegExp(`^/api/parties/${ids.buyer}$`), 'input[name="name"]'],
  ['a bank statement, its layout', () => '/accounts/bank', /^\/api\/bank\/accounts\/[0-9a-f-]+\/statement-format$/, 'input[name="dateColumn"]'],
  ['a bank statement, the accounts', () => '/accounts/bank', /^\/api\/money-accounts$/, 'input[name="dateColumn"]'],
  ['a transfer', () => '/accounts/transfers/new', /^\/api\/money-accounts$/, 'textarea, .kit-form input[name="notes"], .kit-form input[name="reference"]'],
  ['a payment', () => '/accounts/payments/new', /^\/api\/money-accounts$/, 'textarea, .kit-form input[name="notes"], .kit-form input[name="reference"]'],
];
for (const [what, path, api, box] of forms) test(`928-3 typing in ${what} survives a re-read that fails`, async ({ page }) => {
  test.setTimeout(120_000); const g = await fail(page, typeof api === 'function' ? api() : api); await page.goto(path()); await settled(page);
  const at = main(page).locator(`.kit-form ${box}`).filter({ visible: true }).first(); await at.click(); await at.fill(''); await page.keyboard.type('Half typed'); await expect(at).toHaveValue('Half typed');
  for (const mode of ['off', 'down', 'refused'] as const) {
    g.mode = mode; g.failed = 0; await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange'))); await expect.poll(() => g.failed, { timeout: 20_000 }).toBeGreaterThanOrEqual(mode === 'refused' ? 1 : 3); await page.waitForTimeout(700); g.mode = 'open';
    await expect(at, mode).toHaveValue('Half typed'); await expect(at, mode).toBeFocused(); await expect(main(page).locator('.page-state')).toHaveCount(0); await plain(page, `${what} ${mode}`);
  }
  // A re-read that comes keeps it too.
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange'))); await page.waitForTimeout(1500); await expect(at).toHaveValue('Half typed');
});
test('928-4 bank reconciliation: half-typed, whole, emptied, and another bank', async ({ page }) => {
  test.setTimeout(120_000); const HALF = 'Type the whole date, or leave the box empty.'; await page.goto('/accounts/bank/reconciliation?date='); await settled(page);
  const box = page.locator('input[type="date"]').and(page.getByLabel('As at')), said = main(page).getByRole('alert').filter({ hasText: HALF }), bad = () => box.evaluate((b: HTMLInputElement) => b.validity.badInput); let reads = 0; page.on('request', (r) => { if (/\/reconciliation$/.test(new URL(r.url()).pathname) && r.url().includes('/api/')) reads += 1; });
  await box.pressSequentially('12/'); await box.blur(); await expect(said).toBeVisible(); expect(await bad()).toBe(true); expect(reads).toBe(0); await expect(box).toHaveAttribute('aria-invalid', 'true'); await expectAccessible(page); expect(await sideways(page)).toBeLessThanOrEqual(0);
  await box.fill('2026-12-10'); await expect(said).toHaveCount(0); await expect.poll(() => reads).toBeGreaterThan(0); expect(new URL(page.url()).searchParams.get('date')).toBe('2026-12-10'); await settled(page); await expect(main(page)).not.toContainText('Something went wrong');
  const banks = main(page).locator('.admin-toolbar').getByRole('button'); if (await banks.count() > 1) { await banks.nth(1).click(); await expect(box).toHaveValue('2026-12-10'); expect(new URL(page.url()).searchParams.get('date')).toBe('2026-12-10'); }
  await page.reload(); await settled(page); await expect(box).toHaveValue('2026-12-10');
  await box.fill(''); await expect(said).toHaveCount(0); expect(await bad()).toBe(false); expect(new URL(page.url()).searchParams.get('date')).toBe(''); await expectAccessible(page);
  await page.goto('/accounts/bank/reconciliation'); await settled(page); await expect(box).toHaveValue(today);
});
test('928-5 a record and an edit page keep the keyboard’s place after Try again', async ({ page }) => {
  test.setTimeout(180_000);
  for (const [path, api] of [[`/admin/items/${item('plain').id}`, `/api/items/${item('plain').id}`], [`/admin/parties/${ids.buyer}`, `/api/parties/${ids.buyer}`], [`/purchases/receipts/${made.receipt}/edit`, `/api/purchasing/receipts/${made.receipt}`], ['/hr/hiring', '/api/hr/openings']] as const) {
    const g = await fail(page, new RegExp(`^${api}$`)); g.mode = 'down'; await page.goto(path); await expect(again(page), path).toHaveCount(1, { timeout: 20_000 }); N(`${path} place after`, await retry(page, g, path)); await settled(page); await page.keyboard.press('Tab'); expect((await place(page)).inside, `${path}: the next Tab stays on the page`).toBe(true);
  }
});
test('928-6 My sessions: a list already read stays when a re-read fails, and says so', async ({ page }) => {
  test.setTimeout(120_000); const g = await fail(page, /^\/api\/me\/sessions$/); await page.goto('/account/sessions'); await settled(page); const rows = async () => (await main(page).innerText()).replace(/\d\d:\d\d/g, 'TIME'), first = (await rows()).split('\n').slice(0, 4).join('|'); N('sessions', first);
  for (const [mode, words] of [['down', DOWN], ['off', OFF], ['refused', REFUSED]] as const) {
    g.mode = mode; g.failed = 0; await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange'))); const said = main(page).getByRole('alert').filter({ hasText: words }); await expect(said, mode).toHaveCount(1, { timeout: 20_000 }); expect((await rows()).split('\n').slice(0, 4).join('|')).toBe(first); await expect(again(page)).toHaveCount(mode === 'refused' ? 0 : 1); await plain(page, mode); await expectAccessible(page);
    if (mode !== 'refused') { await retry(page, g, `sessions ${mode}`); await expect(main(page).getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0); }
  }
});
