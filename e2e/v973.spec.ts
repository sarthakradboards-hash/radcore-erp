// Test round only, never merged (RAD-277, #973): a record page's head, its main button and its More menu. Made-up data.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { contractFor, fake, loadContracts } from './fakes924.ts';
import { expect, seriousA11yIssues, test } from './fixtures.ts';
import { call, seedSales, theme, today } from './o3.ts';
import { apiSignIn, seedPerson, seedRole, stateFor } from './people.ts';

test.use({ storageState: stateFor('admin'), actionTimeout: 15_000 });
// WebKit's own screenshots put a stylesheet line in the console: taken out again after each.
let said: string[] = []; test.beforeEach(({ pageProblems }) => { said = pageProblems; });
const shot = async (p: Page, how: Parameters<Page['screenshot']>[0]) => { const had = said.length; await p.screenshot(how); await p.waitForTimeout(150); const mine = said.splice(had).filter((x) => !/inline/.test(x) || !/style-src|stylesheet/.test(x)); said.push(...mine); };
const N = (what: string, v: unknown) => console.log(`V973 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
const ID = 'e2e0e2e0-0000-4000-8000-00000000abcd';
const ALL = ['sales:read', 'sales:write', 'invoices:write', 'invoices:cancel', 'credit_notes:write', 'receipts:write', 'purchases:read', 'purchases:write', 'inward:read', 'inward:write', 'inward:qc', 'bills:read', 'bills:write', 'payments:write', 'cost:read', 'leads:read', 'leads:write',
  'jobs:read', 'jobs:work', 'jobs:assign', 'jobs:cancel', 'jobs:hand_back', 'jobs:intake', 'estimates:read', 'stock:read', 'reports:read'];
type Case = [name: string, page: string, read: RegExp, set: Record<string, unknown>, more: string[], main: RegExp | null];
const CASES: Case[] = [
  ['invoice draft', 'sales/invoices', /^\/sales\/invoices\/[^/]+$/, { status: 'draft' }, ['Delete'], /^Confirm$/],
  ['invoice posted', 'sales/invoices', /^\/sales\/invoices\/[^/]+$/, { status: 'posted' }, ['Credit note', 'Cancel the invoice'], null],
  ['order draft', 'sales/orders', /^\/sales\/orders\/[^/]+$/, { status: 'draft', fromJob: false }, ['Delete'], /^Confirm/],
  ['order confirmed', 'sales/orders', /^\/sales\/orders\/[^/]+$/, { status: 'confirmed', fromJob: false }, ['Close the order', 'Cancel the order'], null],
  ['quotation draft', 'sales/quotes', /^\/sales\/quotes\/[^/]+$/, { status: 'draft', orderId: null }, ['Delete'], null],
  ['quotation sent', 'sales/quotes', /^\/sales\/quotes\/[^/]+$/, { status: 'sent', orderId: null }, ['Close it'], /^Confirm/],
  ['PO draft', 'purchases/orders', /^\/purchas[^/]*\/(orders\/)?[^/]+$|^\/purchase-orders\/[^/]+$/, { status: 'draft', awaitingApproval: false }, ['Delete', 'Cancel the PO'], /^Confirm order/],
  ['PO placed', 'purchases/orders', /^\/purchas[^/]*\/(orders\/)?[^/]+$|^\/purchase-orders\/[^/]+$/, { status: 'placed', awaitingApproval: false }, ['Close short', 'Cancel the PO'], null],
  ['receipt draft', 'purchases/receipts', /receipts\/[^/]+$|inward\/[^/]+$/, { status: 'draft' }, ['Delete'], /^Validate/],
  ['receipt posted', 'purchases/receipts', /receipts\/[^/]+$|inward\/[^/]+$/, { status: 'posted' }, ['Cancel the receipt'], null],
  ['bill draft', 'purchases/bills', /bills\/[^/]+$/, { status: 'draft', awaitingApproval: false }, ['Delete'], /^Confirm$/],
  ['bill posted', 'purchases/bills', /bills\/[^/]+$/, { status: 'posted' }, ['Cancel'], null],
  ['lead open', 'crm/leads', /^\/leads\/[^/]+$/, { id: ID, stage: 'contacted', optedOutAt: null }, ['Mark as lost', 'Quick reply', 'Edit details', 'Hand on'], null],
  ['lead lost', 'crm/leads', /^\/leads\/[^/]+$/, { id: ID, stage: 'lost', optedOutAt: null }, ['Quick reply', 'Edit details', 'Hand on'], null],
  ['job in repair', 'workshop/jobs', /^\/jobs\/[^/]+$/, { id: ID, status: 'repair' }, ['Cancel job'], /^Repair done/],
  ['job at ready', 'workshop/jobs', /^\/jobs\/[^/]+$/, { id: ID, status: 'ready' }, ['Change technician'], null],
  ['job at diagnosis', 'workshop/jobs', /^\/jobs\/[^/]+$/, { id: ID, status: 'diagnosis' }, ['Cancel job'], null],
  ['job cancelled', 'workshop/jobs', /^\/jobs\/[^/]+$/, { id: ID, status: 'cancelled' }, ['Reopen job'], null],
];
const head = (page: Page) => page.locator('#main .page-head').first(), more = (page: Page) => page.getByRole('main').getByRole('button', { name: 'More', exact: true });
const answers = async (page: Page, c: Case | null, keys: string[] | null) => { const all = await loadContracts(); await page.route(/\/api\//, async (route) => { const path = new URL(route.request().url()).pathname.replace(/^\/api/, '');
  if (path === '/me' && keys !== null) { const r = await route.fetch(); if (!r.ok()) return route.fulfill({ response: r }); const me = await r.json() as { permissions: string[] }; return route.fulfill({ response: r, json: { ...me, permissions: [...new Set([...me.permissions.filter((k) => keys === ALL || /^(session|notifications)/.test(k)), ...keys])] } }); }
  if (c === null || route.request().method() !== 'GET' || /^\/(me|admin\/permissions|number-series|settings|notifications.*)$|\/pdf$/.test(path)) return route.fallback();
  const found = contractFor(all, path); if (found === undefined) return route.fallback(); const json = fake(found.output) as Record<string, unknown>;
  if (path === '/service/technicians') { const jobs = json['jobs'] as Record<string, unknown>[]; if (jobs[0] !== undefined) { jobs[0]['id'] = ID; if (c[0] === 'job at diagnosis') jobs[0]['technicianId'] = null; } }
  if (path === '/sales/deliveries') (json['items'] as Record<string, unknown>[]).forEach((d) => { d['courier'] = null; });
  return route.fulfill({ json: c[2].test(path) && path.includes(ID) ? { ...json, ...c[3] } : json }); }); };
type Seen = { text: string; primary: boolean; x: number; y: number; w: number; h: number };
const buttons = (page: Page) => head(page).locator('.page-head-actions').evaluate((box) => [...box.querySelectorAll<HTMLElement>('button, a')].filter((e) => e.checkVisibility()).map((e) => { const r = e.getBoundingClientRect(); return { text: e.innerText.trim(), primary: e.classList.contains('kit-button-primary'), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; })) as Promise<Seen[]>;
for (const c of CASES) test(`973-1 ${c[0]}: one main button, last; the rare ones under More`, async ({ page }) => {
  test.setTimeout(150_000); await answers(page, c, ALL); await page.setViewportSize({ width: 1366, height: 768 }); await page.goto(`/${c[1]}/${ID}`); await expect(head(page).locator('.page-head-actions')).toBeVisible({ timeout: 20_000 }); await expect(more(page)).toBeVisible(); await page.waitForTimeout(800);
  const found: string[] = [], note = (ok: boolean, what: string) => { if (!ok) found.push(what); }; await shot(page, { path: test.info().outputPath('1366-light.png') });
  const plain = await buttons(page), main = plain.filter((b) => b.primary); N(c[0], plain.map((b) => `${b.primary ? '*' : ''}${b.text}`)); note(main.length <= 1, `${main.length} main buttons`); note(main.length === 0 || plain.at(-1)!.primary, 'the main button is not last'); if (c[5] !== null) note(main.length === 1 && c[5].test(main[0]!.text), `main is ${main[0]?.text}`);
  note(await page.locator('#main h1').count() === 1, 'not one h1'); note((await head(page).locator('.kit-badge').innerText().catch(() => '')).trim() !== '', 'no status badge');
  // By keyboard: opened, walked, left with Escape; the cursor goes back to More.
  await more(page).focus(); await page.keyboard.press('Enter'); const menu = page.getByRole('menu'); await expect(menu).toBeVisible(); const items = (await menu.getByRole('menuitem').allInnerTexts()).map((x) => x.trim()); N(`${c[0]} More`, items);
  for (const want of c[4]) note(items.some((x) => want === 'Cancel' ? x.startsWith('Cancel') : x === want), `“${want}” is not under More`); for (const x of items) note(!plain.some((b) => b.text === x), `“${x}” is in both places`); note(new Set(items).size === items.length, 'twice in the menu');
  await page.keyboard.press('ArrowDown'); note(await menu.getByRole('menuitem').evaluateAll((all) => all.includes(document.activeElement as HTMLElement)), 'the arrows do not walk the menu'); await page.keyboard.press('Escape'); await expect(menu).toHaveCount(0); await expect(more(page)).toBeFocused();
  for (const width of [320, 390, 768, 1366]) for (const to of ['light', 'dark'] as const) { await page.setViewportSize({ width, height: 740 }); await theme(page, to); const at = `${width} ${to}: `; await page.evaluate(() => scrollTo(0, 0)); if (to === 'dark' || width < 1366) await shot(page, { path: test.info().outputPath(`${width}-${to}.png`) });
    const b = await buttons(page), m = b.find((x) => x.primary); note(b.every((x) => x.x >= 0 && x.x + x.w <= width && x.h >= 24), `${at}a button is off the screen or too low`); for (const [i, p] of b.entries()) for (const q of b.slice(i + 1)) note(p.x + p.w <= q.x || q.x + q.w <= p.x || p.y + p.h <= q.y || q.y + q.h <= p.y, `${at}“${p.text}” is over “${q.text}”`);
    if (m !== undefined && width <= 768) note(b.every((x) => x === m || x.y + x.h <= m.y), `${at}the main button has no row of its own below the plain ones`); if (m !== undefined && width === 1366) note(b.every((x) => x === m || x.y < m.y || x.x < m.x), `${at}the main button is not at the right`);
    found.push(...(await page.evaluate(() => { const out: string[] = [], r = document.documentElement; if (r.scrollWidth > r.clientWidth) out.push(`${r.scrollWidth - r.clientWidth}px sideways`); for (const e of document.querySelectorAll<HTMLElement>('.record-linked .kit-badge, .record-linked a, .record-linked button')) { const h = e.getBoundingClientRect().height; if (h > (e.matches('.kit-badge') ? 32 : 52)) out.push(`“${e.innerText.slice(0, 40)}” is ${Math.round(h)}px high`); }
      const tabs = document.querySelector('.record-tabs'); if (tabs !== null && new Set([...tabs.children].map((x) => Math.round(x.getBoundingClientRect().top))).size > 1) out.push('the tabs wrap'); return out; })).map((x) => at + x));
    await more(page).click(); await expect(menu).toBeVisible(); const box = (await menu.boundingBox())!; note(box.x >= 0 && box.x + box.width <= width && box.y + box.height <= 741, `${at}the menu leaves the screen`); if (width === 320) await shot(page, { path: test.info().outputPath(`menu-${width}-${to}.png`) }); await page.keyboard.press('Escape'); await expect(menu).toHaveCount(0);
    if (width !== 768) found.push(...(await seriousA11yIssues(page)).map((x) => at + String(x))); }
  // A pop-up opened from the menu, and left again: the cursor is not lost.
  const risky = c[4].at(-1)!; await more(page).click(); await menu.getByRole('menuitem', { name: risky === 'Cancel' ? /^Cancel/ : risky, exact: true }).click(); const gone = page.url(); if (!gone.includes('/new')) { const d = page.locator('[role="dialog"], [role="alertdialog"]'); await expect(d).toBeVisible(); await page.keyboard.press('Escape'); await expect(d).toHaveCount(0); await page.waitForTimeout(300); const on = await page.evaluate(() => `${document.activeElement?.tagName} ${(document.activeElement as HTMLElement | null)?.innerText?.slice(0, 20) ?? ''}`); N(`${c[0]} cursor after closing “${risky}”`, on); note(!on.startsWith('BODY'), 'the cursor is lost after the pop-up'); }
  expect([...new Set(found)]).toEqual([]);
});
test('973-2 a reader is offered nothing to change', async ({ page, baseURL }) => {
  test.setTimeout(240_000);
  const READ = ['session:read', 'sales:read', 'purchasing:read', 'stock:read', 'leads:read', 'jobs:read', 'cost:read'], found: string[] = [];
  // The server reads who is signed in, so the reader is a real person with a real role.
  await seedRole('x_reader_only', 'E2E reader only', READ); const who = await apiSignIn(baseURL!, (await seedPerson('x_reader_only')).email); await page.context().clearCookies(); await page.context().addCookies((await who.storageState()).cookies); await who.dispose();
  const real = (await (await page.request.get('/api/me')).json()) as { permissions: string[] }; N('reader holds', real.permissions); found.push(...real.permissions.filter((k) => !READ.includes(k)).map((k) => `the reader also holds ${k}`));
  for (const c of CASES) { await page.unrouteAll({ behavior: 'ignoreErrors' }); await answers(page, c, null); await page.goto(`/${c[1]}/${ID}`); await expect(page.locator('#main h1')).toBeVisible({ timeout: 20_000 }); await page.waitForTimeout(700); const left = await head(page).count() === 0 ? ['no head'] : (await buttons(page)).map((b) => b.text); N(`reader ${c[0]}`, left); if (await more(page).count() > 0) found.push(`${c[0]}: More`); for (const x of left) if (c[4].includes(x) || c[5]?.test(x) === true || /^(Edit|Confirm|Validate|Mark|Send|Change|Receive|Create|Register|Record|Repair|Assign|Drop|Make|Close|Cancel|Delete)/.test(x)) found.push(`${c[0]}: ${x}`); }
  // And the server refuses the same person, whatever a page shows.
  for (const path of ['/sales/orders/:id/confirm', '/sales/invoices/:id/post', '/purchasing/orders/:id/place', '/purchasing/bills/:id/post', '/jobs/:id/cancel']) { const res = await page.request.post(`/api${path.replace(':id', ID)}`, { headers: { origin: new URL(baseURL!).origin, 'idempotency-key': randomUUID() }, data: { id: ID, reason: 'E2E: a reader' } }); N(`reader sends ${path}`, res.status()); if (res.status() !== 403) found.push(`${path} answered ${res.status()}`); }
  expect(found).toEqual([]);
});
test('973-3 a real lead worked by keyboard through More: details, then lost with a reason', async ({ page }) => {
  await page.goto('/crm/leads/new'); await page.getByRole('textbox', { name: 'Phone' }).fill(`97${String(Date.now()).slice(-8)}`); await page.getByRole('textbox', { name: 'Name' }).fill(`Asha ${randomUUID().slice(0, 5)}`); await page.getByRole('button', { name: 'Add the lead', exact: true }).click(); await expect(page).toHaveURL(/\/crm\/leads\/[0-9a-f-]{36}$/); await expect(more(page)).toBeVisible();
  const pick = async (name: string) => { await more(page).focus(); await page.keyboard.press('Enter'); const item = page.getByRole('menuitem', { name, exact: true }); await expect(item).toBeVisible(); for (let i = 0; i < 9 && !(await item.evaluate((e) => e === document.activeElement)); i++) await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await expect(page.getByRole('dialog')).toBeVisible(); };
  await pick('Edit details'); const name = page.getByRole('dialog').getByRole('textbox', { name: 'Name', exact: true }), now = `Asha Rao ${randomUUID().slice(0, 5)}`; await name.fill(now); await name.press('Enter'); await expect(page.getByRole('dialog')).toHaveCount(0); await expect(page.locator('#main h1')).toHaveText(now); N('cursor after saving', await page.evaluate(() => document.activeElement?.tagName));
  await page.reload(); await expect(page.locator('#main h1')).toHaveText(now); await pick('Mark as lost'); await shot(page, { path: test.info().outputPath('lost.png') }); N('lost pop-up', (await page.getByRole('dialog').innerText()).slice(0, 300));
});
test('973-4 a person with read rights only: real drafts of an order and a receipt stay as they are', async ({ browser, baseURL }) => {
  test.setTimeout(240_000); const s = await seedSales(browser, baseURL!), u = randomUUID().slice(0, 6), found: string[] = [];
  const READ = ['session:read', 'sales:read', 'purchasing:read', 'stock:read', 'cost:read']; await seedRole('x_reader_drafts', 'E2E reader drafts', READ);
  const own = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! }), adm = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! }), a = adm.request, reader = await apiSignIn(baseURL!, (await seedPerson('x_reader_drafts')).email);
  try {
    const order = await call<{ id: string }>(a, 'post', '/sales/orders', { partyId: s.dealerId, businessDate: today, notes: null, lines: [{ itemId: s.itemId, qty: '1', rate: '1000.00', discountPercent: '0' }] });
    const place = async (kind: string) => (await call<{ id: string }>(a, 'post', '/stock/locations', { code: `R${kind[0]}${u}`, name: `Reader ${kind} ${u}`, kind })).id;
    const supplierId = (await call<{ id: string }>(a, 'post', '/parties', { name: `Reader supplier ${u}`, kinds: ['supplier'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null })).id;
    const po = await call<{ id: string }>(a, 'post', '/purchasing/orders', { supplierId, businessDate: today, expectedBy: null, notes: null, lines: [{ itemId: s.itemId, qty: '2.000', rate: '10.00' }] });
    const asked = await call<{ approvalId: string | null; versionHash: string | null }>(a, 'post', `/purchasing/orders/${po.id}/place`, { id: po.id });
    if (asked.approvalId !== null) await call(own.request, 'post', `/approvals/purchase-order/${asked.approvalId}/decision`, { id: asked.approvalId, decision: 'approve', versionHash: asked.versionHash });
    const lineOf = async (path: string) => (await call<{ lines: { id: string }[] }>(a, 'get', path)).lines[0]!.id;
    const receipt = await call<{ id: string }>(a, 'post', '/purchasing/receipts', { orderId: po.id, businessDate: today, locationId: await place('store'), rejectsLocationId: await place('rejected'), supplierRef: null, notes: null, lines: [{ orderLineId: await lineOf(`/purchasing/orders/${po.id}`), received: '2.000' }] });
    const lineId = await lineOf(`/purchasing/receipts/${receipt.id}`), body = { lines: [{ lineId, batches: [{ batchNo: null, accepted: '2.000', rejected: '0.000' }], rejectReason: null, serials: [] }] };
    for (const [what, path, act, data] of [['order', `/sales/orders/${order.id}`, 'confirm', {}], ['receipt', `/purchasing/receipts/${receipt.id}`, 'post', body]] as const) {
      const send = (r: typeof a) => r.post(`/api${path}/${act}`, { headers: { origin: new URL(baseURL!).origin, 'idempotency-key': randomUUID() }, data });
      const before = JSON.stringify(await call(a, 'get', path)), res = await send(reader), said = await res.text(), after = JSON.stringify(await call(a, 'get', path)); N(`reader and a real ${what}`, { status: res.status(), said: said.slice(0, 160), same: before === after, draft: /"status":"draft"/.test(after) });
      if (res.status() !== 403) found.push(`${what}: answered ${res.status()}`); if (before !== after) found.push(`${what}: changed`); if (!/"status":"draft"/.test(after)) found.push(`${what}: not a draft`);
      // The very same request from someone who may: so it was the right that was missing, not the request.
      const may = await send(a); N(`admin and the same ${what}`, may.status()); if (may.status() !== 200) found.push(`${what}: the admin got ${may.status()} ${(await may.text()).slice(0, 200)}`);
    }
  } finally { await reader.dispose(); await own.close(); await adm.close(); }
  expect(found).toEqual([]);
});
