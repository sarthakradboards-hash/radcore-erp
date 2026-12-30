// Test round only, never merged (RAD-277, #926): the audit trail names and links records, and only for who may open them. Made-up data.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, seriousA11yIssues, test } from './fixtures.ts';
import { call, enc, main, seedSales, sql, today } from './o3.ts';
import { apiSignIn, seedPerson, seedRole } from './people.ts';
test.use({ expectedStatuses: [400, 401, 403, 404], actionTimeout: 20_000 });
const N = (what: string, v: unknown) => console.log(`V926 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
type Row = { id: string; tableName: string; recordId: string; ownerId: string | null; refs: Record<string, { table: string; label: string | null }> };
type Cookies = Parameters<ReturnType<Page['context']>['addCookies']>[0];
let s: Awaited<ReturnType<typeof seedSales>>, admin: Cookies, only: Cookies, sales: Cookies;
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(300_000); await seedRole('x_audit_only', 'E2E audit only', ['session:read', 'audit:read']); await seedRole('x_audit_sales', 'E2E audit and sales', ['session:read', 'audit:read', 'sales:read']);
  s = await seedSales(browser, baseURL!);
  const as = async (role: string) => { const a = await apiSignIn(baseURL!, (await seedPerson(role)).email); const c = (await a.storageState()).cookies as Cookies; await a.dispose(); return c; };
  admin = await as('admin'); only = await as('x_audit_only'); sales = await as('x_audit_sales');
});
const trail = async (page: Page, filter: object) => (await call<{ items: Row[] }>(page.request, 'get', `/admin/audit?input=${enc({ filter: { occurred: { from: today, to: today }, ...filter }, limit: 50 })}`)).items;
const rows = (page: Page) => main(page).locator('tr[data-row]').filter({ visible: true });
const open = async (page: Page) => { await page.goto('/admin/audit'); await expect(rows(page).first()).toBeVisible({ timeout: 20_000 }); await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined); };
const filters = (page: Page) => main(page).getByRole('button', { name: /^Filters( \(on\))?$/ }).filter({ visible: true });
const show = async (page: Page, by: { kind?: string; number?: string; id?: string }) => {
  const f = page.getByRole('form').filter({ visible: true }); await f.getByLabel('Kind of record').selectOption(by.kind ?? ''); await f.getByLabel('Exact document number').fill(by.number ?? ''); await f.getByLabel('Record id').fill(by.id ?? '');
  const got = page.waitForResponse((r) => r.url().includes('/api/admin/audit?'), { timeout: 5_000 }).catch(() => undefined); await f.getByRole('button', { name: 'Show', exact: true }).click(); await got; await expect(main(page).locator('.kit-skeleton').filter({ visible: true })).toHaveCount(0);
};
const scan = (page: Page) => page.evaluate(() => {
  const bad = new Set<string>(), codes = new Set<string>(); let pairs = 0;
  for (const d of document.querySelectorAll('#main .admin-changes > div')) { pairs += 1; const k = d.querySelector('dt')!.textContent!, v = d.querySelector('dd')!.textContent!;
    if (k.includes('_') || !/^[A-Z]/.test(k)) bad.add(`name “${k}”`); if (/\bnull\b|undefined|masked"|\[redacted\]|\[object|NaN|Invalid Date|[{}]|\[\]/.test(v)) bad.add(`${k}: ${v.slice(0, 60)}`);
    if (/\d{4}-\d\d-\d\d|T\d\d:\d\d/.test(v)) bad.add(`date ${k}: ${v.slice(0, 40)}`); if (/^[a-z]+_[a-z_]+$/.test(v)) codes.add(`${k}: ${v.slice(0, 50)}`); if (/[0-9a-f]{8}-[0-9a-f]{4}-/.test(v)) bad.add(`id ${k}: ${v.slice(0, 50)}`); }
  const what = [...document.querySelectorAll<HTMLElement>('#main tr[data-row] [data-col="what"]')].filter((e) => e.checkVisibility()).map((e) => e.textContent ?? ''); for (const w of what) if (/[0-9a-f]{8}-[0-9a-f]{4}-/.test(w)) bad.add(`record “${w.slice(0, 80)}”`); else if (/_/.test(w)) codes.add(`record ${w.slice(0, 50)}`);
  return { pairs, bad: [...bad], codes: [...codes].slice(0, 12), what: [...new Set(what)].slice(0, 25), sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth };
});
test('926-1 with every right: each kind of record is named, and its link opens that very record', async ({ page }) => {
  test.setTimeout(400_000); await page.context().addCookies(admin); await open(page); const links = new Map<string, { href: string; text: string }>(), wrong: string[] = [];
  for (let i = 0; i < 8; i++) { const more = main(page).getByRole('button', { name: /show more/i }).filter({ visible: true }).first(); if (await more.count() === 0) break; const n = await rows(page).count(); await more.click(); await expect.poll(() => rows(page).count()).toBeGreaterThan(n); }
  const all = await scan(page); N('trail', all); wrong.push(...all.bad);
  for (const l of await main(page).locator('tr[data-row] a').evaluateAll((a) => a.map((x) => ({ href: x.getAttribute('href')!, text: x.textContent! })))) if (!links.has(l.href.replace(/\/[^/]+$/, ''))) links.set(l.href.replace(/\/[^/]+$/, ''), l);
  N('kinds linked', [...links.keys()]); expect(links.size).toBeGreaterThan(5);
  for (const [kind, l] of links) { await page.goto(l.href); await expect(main(page).getByRole('heading', { level: 1 }).first()).toBeVisible({ timeout: 20_000 }).catch(() => wrong.push(`${kind}: no heading`)); await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined); const text = await main(page).innerText(); if (!text.includes(l.text)) wrong.push(`${kind}: “${l.text}” isn't on the page: ${text.slice(0, 120)}`); }
  // A click, not only the address.
  await open(page); await show(page, { id: s.open.id }); const link = rows(page).first().locator('[data-col="what"] a'); await expect(link).toHaveText(s.open.number); await link.click(); await expect(page).toHaveURL(new RegExp(`/sales/invoices/${s.open.id}$`)); await expect(main(page).getByRole('heading', { level: 1 })).toContainText(s.open.number);
  expect(wrong).toEqual([]);
});
test('926-2 the exact number finds the document and its lines, and nothing else', async ({ page }) => {
  await page.context().addCookies(admin); const found = await trail(page, { number: s.open.number }); expect(found.length).toBeGreaterThan(1); expect(found.filter((r) => r.recordId !== s.open.id && r.ownerId !== s.open.id)).toEqual([]); N('by number', [...new Set(found.map((r) => r.tableName))]);
  await open(page); await show(page, { number: s.open.number }); await expect(rows(page)).toHaveCount(found.length); N('said', await rows(page).locator('[data-col="what"]').allInnerTexts()); await expect(rows(page).filter({ hasText: `on Invoice ${s.open.number}` }).first()).toBeVisible();
  for (const number of [s.open.number.slice(0, -1), 'NO-SUCH/1']) { await show(page, { number }); await expect(main(page).getByText('No changes in this range.').filter({ visible: true })).toBeVisible(); }
});
test('926-3 a role that may not open a record gets no link, no name and no number', async ({ page }) => {
  const seen: string[] = []; page.on('response', (r) => { if (r.url().includes('/api/admin/audit?')) void r.text().then((x) => seen.push(x)).catch(() => undefined); });
  await page.context().addCookies(only); expect(await trail(page, { number: s.open.number }), 'the number search').toEqual([]);
  for (const id of [s.open.id, s.dealerId, s.itemId]) { const got = await trail(page, { recordId: id }); expect(got.length).toBeGreaterThan(0); expect(got.flatMap((r) => Object.values(r.refs)).filter((x) => x.label !== null)).toEqual([]); }
  await open(page); await expect(main(page).locator('tr[data-row] a')).toHaveCount(0); N('kinds only', (await scan(page)).what);
  await show(page, { id: s.open.id }); await expect(rows(page).first().locator('[data-col="what"]')).toHaveText(/invoice/i); await expect(main(page).locator('tr[data-row] a')).toHaveCount(0);
  // The values themselves (an invoice's own number, a party's own name) are part of what was changed: said here as a fact.
  for (const [what, id, secret] of [['invoice', s.open.id, s.open.number], ['party', s.dealerId, s.DEALER]] as const) { await show(page, { id }); N(`${what}: its ${what === 'party' ? 'name' : 'number'} among the changed values`, (await rows(page).allTextContents()).join('\n').includes(secret)); N(`${what} row`, (await rows(page).first().textContent())?.slice(0, 700)); }
  await page.waitForTimeout(500); expect(seen.some((x) => /"label":"/.test(x)), 'a name in the answer').toBe(false);
  // Sales only: the invoice is named and opens; its customer is not.
  await page.context().clearCookies(); await page.context().addCookies(sales); const mine = await trail(page, { recordId: s.open.id }); const refs = mine.flatMap((r) => Object.values(r.refs)); expect(refs.filter((x) => x.table === 'invoices').every((x) => x.label === s.open.number)).toBe(true); expect(refs.filter((x) => x.table !== 'invoices' && !['deliveries', 'sales_orders'].includes(x.table) && x.label !== null)).toEqual([]);
  await open(page); await show(page, { id: s.open.id }); const link = rows(page).first().locator('[data-col="what"] a'); await expect(link).toHaveText(s.open.number); await link.click(); await expect(main(page).getByRole('heading', { level: 1 })).toContainText(s.open.number);
});
test('926-4 a filter is not unsaved work: a record’s link opens without a question', async ({ page }) => {
  const asked: string[] = []; page.on('dialog', (d) => { asked.push(`${d.type()}: ${d.message()}`); void d.accept(); }); await page.context().addCookies(admin); await open(page);
  await show(page, { number: s.open.number }); await rows(page).first().locator('[data-col="what"] a').first().click(); await expect(page).toHaveURL(/\/sales\//); expect(asked, 'after Show').toEqual([]);
  await open(page); await page.getByRole('form').filter({ visible: true }).getByLabel('Exact document number').fill('half'); await rows(page).locator('[data-col="what"] a').first().click(); await expect(page).not.toHaveURL(/\/admin\/audit$/); expect(asked, 'typed, not shown').toEqual([]);
});
test('926-5 the Security events tab: in words, filtered, by keyboard', async ({ page, baseURL }) => {
  const failed = await page.request.post('/api/sign-in', { headers: { origin: baseURL!, 'idempotency-key': randomUUID() }, data: { email: 'nobody@e2e.test', password: 'wrong-password-here' } }); N('failed sign-in answered', failed.status());
  await page.context().addCookies(admin); await open(page); await page.getByRole('tab', { name: 'Changes' }).focus(); await page.keyboard.press('ArrowRight'); await expect(page.getByRole('tab', { name: 'Security events' })).toHaveAttribute('aria-selected', 'true'); await expect(rows(page).first()).toBeVisible();
  const all = await scan(page); N('events', all); N('first rows', (await rows(page).allInnerTexts()).slice(0, 6)); expect(all.bad).toEqual([]);
  const f = page.getByRole('form').filter({ visible: true }), kinds = f.getByRole('combobox').first(); const options = await kinds.locator('option').allInnerTexts(); N('kinds', options);
  await kinds.selectOption({ label: 'Signed in' }).catch(async () => { await kinds.selectOption('sign_in'); }); await f.getByRole('button', { name: 'Show', exact: true }).click(); await page.waitForLoadState('networkidle'); await expect.poll(async () => new Set(await rows(page).locator('[data-col="kind"]').allInnerTexts()).size).toBe(1);
  await f.getByLabel('From').fill('2026-12-31'); await f.getByLabel('To', { exact: true }).fill('2026-12-01'); await f.getByRole('button', { name: 'Show', exact: true }).click(); await expect(main(page).getByText('The start date is after the end date').filter({ visible: true })).toBeVisible();
});
// In WebKit Playwright's own picture adds an inline style, which the page's rules refuse: those lines are the test's, not the app's.
let said: string[] = []; test.beforeEach(({ pageProblems }) => { said = pageProblems; });
const shot = async (p: Page, name: string) => { const had = said.length; await p.screenshot({ path: test.info().outputPath(name) }); await p.waitForTimeout(150); const mine = said.splice(had).filter((x) => !/inline/.test(x) || !/style-src|stylesheet/.test(x)); said.push(...mine); };
test('926-6 both tabs at 320, 768 and 1366 px, light and dark; a long row opens by keyboard', async ({ page }) => {
  test.setTimeout(300_000); const found: string[] = []; await page.context().addCookies(admin); await open(page);
  for (const tab of ['Changes', 'Security events']) { await page.getByRole('tab', { name: tab }).click(); await expect(rows(page).first()).toBeVisible();
    for (const width of [320, 390, 768, 1024, 1280, 1366]) for (const colorScheme of ['light', 'dark'] as const) {
      await page.setViewportSize({ width, height: 800 }); await page.emulateMedia({ colorScheme }); const at = `${tab} ${width} ${colorScheme}`; const fold = filters(page), form = page.getByRole('form').filter({ visible: true });
      // At phone width the filters are folded away: opened by keyboard in light, by a click in dark.
      if (width <= 768) { await expect(form, at).toHaveCount(0); await expect(fold).toHaveAttribute('aria-expanded', 'false'); if (colorScheme === 'light') { await shot(page, `${at.replaceAll(' ', '-')}-folded.png`); await fold.focus(); await page.keyboard.press('Enter'); } else await fold.click(); await expect(fold).toHaveAttribute('aria-expanded', 'true'); await expect(form, at).toHaveCount(1); }
      else { await expect(form, at).toHaveCount(1); await expect(fold).toHaveCount(0); } const m = await page.evaluate(() => { const wide = document.documentElement.clientWidth, out: string[] = []; const side = document.documentElement.scrollWidth - wide; if (side > 0) out.push(`sideways ${side}px`);
        for (const x of document.querySelectorAll<HTMLElement>('#main .kit-table-scroll')) if (x.checkVisibility() && x.scrollWidth > x.clientWidth + 1) out.push(`the list swipes ${x.scrollWidth - x.clientWidth}px`);
        for (const x of document.querySelectorAll<HTMLElement>('#main .admin-audit-bar :is(input, select, button)')) { const r = x.getBoundingClientRect(); if (x.checkVisibility() && r.width > 1 && (r.right > wide + 1 || r.left < -1 || r.height < 24)) out.push(`filter ${x.getAttribute('name') ?? x.textContent} ${Math.round(r.right - wide)}px off or ${Math.round(r.height)}px high`); } for (const l of document.querySelectorAll<HTMLLabelElement>('#main .admin-audit-bar label')) { const box = l.control; if (!box || !l.checkVisibility() || !box.checkVisibility() || l.contains(box)) continue; const x = l.getBoundingClientRect(), y = box.getBoundingClientRect(); if (Math.min(x.right, y.right) - Math.max(x.left, y.left) > 1 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 1) out.push(`the label ${l.textContent} lies over its box`); if (wide <= 768 && y.width < wide * 0.6) out.push(`${l.textContent} box only ${Math.round(y.width)}px of ${wide}`); } return out; });
      const axe = (await seriousA11yIssues(page)).map(String); found.push(...[...m, ...axe].map((x) => `${at}: ${x}`)); await shot(page, `${at.replaceAll(' ', '-')}.png`); if (width <= 768) { await fold.focus(); await page.keyboard.press('Enter'); await expect(form, at).toHaveCount(0); await expect(fold).toBeFocused(); }
    } }
  await page.emulateMedia({ colorScheme: 'light' }); await page.getByRole('tab', { name: 'Changes' }).click(); const more = rows(page).locator('.admin-more').first(), summary = more.locator('summary'); await expect(summary).toHaveText(/^and \d+ more$/); await summary.focus(); await page.keyboard.press('Enter'); await expect(more).toHaveAttribute('open', ''); expect((await scan(page)).bad).toEqual([]);
  expect(found).toEqual([]);
});
test('926-7 filters on a phone: a wrong range is said, a refused one keeps the filters, and the button says a filter is on', async ({ page, pageProblems }) => {
  await page.context().addCookies(admin); await page.setViewportSize({ width: 320, height: 640 }); await open(page); await filters(page).click(); await expect(filters(page)).toHaveText('Filters'); const f = page.getByRole('form').filter({ visible: true }), press = () => f.getByRole('button', { name: 'Show', exact: true }).click();
  await f.getByLabel('From').fill('2026-12-31'); await f.getByLabel('To', { exact: true }).fill('2026-12-01'); await press(); await expect(main(page).getByText('The start date is after the end date').filter({ visible: true })).toBeVisible();
  await f.getByLabel('From').fill('2015-01-01'); await f.getByLabel('To', { exact: true }).fill(today); await press(); await page.waitForTimeout(1500); const said = await main(page).getByRole('alert').filter({ visible: true }).allInnerTexts(); N('eleven years', said); const refused = pageProblems.findIndex((x) => /422/.test(x) && /admin\/audit/.test(x)); expect(refused, 'the server refused eleven years').toBeGreaterThanOrEqual(0); pageProblems.splice(refused, 1); for (let i = pageProblems.length - 1; i >= 0; i--) if (/status of 422/.test(pageProblems[i]!)) pageProblems.splice(i, 1); await expect(f, 'the filters stay after a refusal').toHaveCount(1);
  await f.getByLabel('From').fill(today); await show(page, { number: s.open.number }); await expect(rows(page).first()).toBeVisible(); await expect(filters(page)).toHaveText('Filters (on)'); await filters(page).click(); await expect(f).toHaveCount(0); await expect(rows(page).first()).toBeVisible();
  // Changed by: a name picked and cleared, the list staying in step.
  await filters(page).click(); const who = main(page).getByRole('combobox', { name: 'Changed by' }).filter({ visible: true }); await who.click(); await who.fill('E2E'); const first = page.getByRole('option').first(); await expect(first).toBeVisible(); const box = (await first.boundingBox())!; expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(320); await show(page, {}); await filters(page).getAttribute('aria-expanded').then(async (e) => { if (e === 'false') await filters(page).click(); }); await who.click(); await who.fill('E2E admin'); await page.getByRole('option').filter({ hasText: 'E2E admin' }).first().click(); await expect.poll(async () => { const by = await rows(page).locator('[data-col="who"]').allInnerTexts(); return by.length > 0 && by.every((x) => x.includes('E2E admin')); }).toBe(true); N('by one person', await rows(page).count()); expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0); expect((await seriousA11yIssues(page)).map(String)).toEqual([]);
});
for (const [tab, api] of [['Changes', '/api/admin/audit'], ['Security events', '/api/admin/security-events']] as const) test(`926-8 ${tab}: a half-typed date is refused in words, by button and by Enter, at 1366 and 320 px`, async ({ page }) => {
  await page.context().addCookies(admin); await open(page); await page.getByRole('tab', { name: tab }).click(); await expect(rows(page).first()).toBeVisible(); let reads = 0; page.on('request', (r) => { if (r.method() === 'GET' && /\/api\/admin\//.test(r.url())) reads += 1; }); N(`${tab} reads from`, api);
  for (const width of [1366, 320]) for (const enter of [false, true]) {
    await page.setViewportSize({ width, height: 800 }); const f = page.getByRole('form').filter({ visible: true }); if (await f.count() === 0) await filters(page).click(); const from = f.getByLabel('From'), kept = await from.inputValue(); await from.fill(''); await from.pressSequentially('12'); const before = reads;
    if (enter) await from.press('Enter'); else await f.getByRole('button', { name: 'Show', exact: true }).click(); await expect(from, `${width} ${enter}`).toHaveAccessibleDescription(/Type the whole date/); await page.waitForTimeout(500); expect(reads).toBe(before); await expect(f).toHaveCount(1); expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await from.fill(kept); await expect(from).not.toHaveAccessibleDescription(/Type the whole date/);
  }
});
test('926-9 every filter by keyboard alone, and paging shows each change once', async ({ page }) => {
  test.setTimeout(240_000); await page.context().addCookies(admin); await page.setViewportSize({ width: 320, height: 640 }); await open(page); await filters(page).focus(); await page.keyboard.press('Enter'); const f = page.getByRole('form').filter({ visible: true }), kbd = page.keyboard; const names: string[] = [];
  // Tab goes through every box in the order it is read, none skipped, and Enter in a box shows the answer.
  await main(page).getByRole('combobox', { name: 'Changed by' }).filter({ visible: true }).focus();
  for (let i = 0; i < 24; i += 1) { const at = await page.evaluate(() => { const e = document.activeElement as HTMLInputElement; return e.labels?.[0]?.textContent ?? e.textContent ?? ''; }); if (names.at(-1) !== at) names.push(at.trim()); if (at.trim() === 'Show') break; await kbd.press(test.info().project.name === 'webkit' ? 'Alt+Tab' : 'Tab'); } N('tab order', names);
  for (const want of ['Changed by', 'Change', 'Kind of record', 'Record id', 'Exact document number', 'From', 'To', 'Show']) expect(names.some((n) => n.startsWith(want)), want).toBe(true);
  await f.getByLabel('Exact document number').focus(); await kbd.type(s.open.number); await kbd.press('Enter'); const found = await trail(page, { number: s.open.number }); await expect.poll(() => rows(page).count(), { timeout: 15_000 }).toBe(found.length); await expect(f.getByLabel('Exact document number')).toBeFocused();
  await open(page); const once = async () => main(page).locator('tr[data-row]').filter({ visible: true }).evaluateAll((all) => all.map((r) => r.getAttribute('data-key')));
  for (let i = 0; i < 3; i += 1) { const more = main(page).getByRole('button', { name: /show more/i }).filter({ visible: true }).first(); if (await more.count() === 0) break; const n = await rows(page).count(); await more.focus(); await kbd.press('Enter'); await expect.poll(() => rows(page).count(), { timeout: 15_000 }).toBeGreaterThan(n); } const keys = await once(); N('paged', keys.length); expect(keys.every(Boolean)).toBe(true); expect(new Set(keys).size).toBe(keys.length);
});
test('926-10 phone, email, address, PAN, bank number and pay never show, on either side of a change, to anyone who sees them masked', async ({ page, baseURL }) => {
  test.setTimeout(240_000); const n = String(Date.now()).slice(-6), secrets = { phone: `98765${n.slice(-5)}`, email: `secret${n}@e2e.test`, street: `Secret Lane ${n}`, city: `Secretpur${n}`, pan: `ABCDE${n.slice(-4)}F`, uan: `100${n}123`, bank: `55501${n}77`, holder: `Holder ${n}`, basic: `4${n.slice(-4)}.37`, hra: `2${n.slice(-4)}.41` };
  const a = await apiSignIn(baseURL!, (await seedPerson('admin')).email), party = { name: `V926 party ${n}`, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: `+91${secrets.phone}`, email: secrets.email, addressLine1: secrets.street, addressLine2: null, city: secrets.city, pincode: '411001' };
  const partyId = (await call<{ id: string }>(a, 'post', '/parties', party)).id; await a.dispose();
  const employee = String((await sql(`insert into radcore.employees (code, name, phone, email, pan, uan) values ($1, $2, $3, $4, $5, $6) returning id`, [`V${n}`, `V926 person ${n}`, `+91${secrets.phone}`, secrets.email, secrets.pan, secrets.uan]))[0]!['id']);
  const pay = String((await sql(`insert into radcore.salary_history (employee_id, from_date, basic, hra, other_allowances, pf_on_full_basic, status, live_from) values ($1, '2026-01-01', $2, $3, 0, false, 'pending', '2026-01-01') returning id`, [employee, secrets.basic, secrets.hra]))[0]!['id']);
  const bank = String((await sql(`insert into radcore.bank_accounts (employee_id, from_date, holder, account_number, ifsc, status, live_from) values ($1, '2026-01-01', $2, $3, 'SBIN0001234', 'pending', '2026-01-01') returning id`, [employee, secrets.holder, secrets.bank]))[0]!['id']);
  // A second value too, so the log holds an old and a new side.
  await sql(`update radcore.employees set phone = '+919000000001', email = 'other@e2e.test', pan = 'ZZZZZ9999Z' where id = $1`, [employee]); await sql(`update radcore.parties set phone = '+919000000001', city = 'Pune' where id = $1`, [partyId]);
  const plain = Object.entries(secrets), leaks: string[] = [], grouped = (v: string) => v.replace(/[,\s₹]/g, '');
  for (const [who, cookies] of [['audit only', only], ['audit and sales', sales], ['admin', admin]] as const) {
    await page.context().clearCookies(); await page.context().addCookies(cookies); await open(page);
    for (const [what, id] of [['party', partyId], ['employee', employee], ['pay', pay], ['bank account', bank]] as const) {
      const answer = JSON.stringify(await trail(page, { recordId: id })); expect(answer.length, `${who} ${what} has rows`).toBeGreaterThan(50); await show(page, { id }); await expect(rows(page).first()).toBeVisible(); const text = grouped((await rows(page).allTextContents()).join('\n'));
      for (const [k, v] of plain) if (grouped(answer).includes(grouped(v)) || text.includes(grouped(v))) leaks.push(`${who}: ${k} in the ${what} change`);
      if (who === 'audit only') { expect(answer).not.toMatch(/"label":"/); N(`${what} row`, text.slice(0, 260)); }
    }
  }
  expect(leaks).toEqual([]);
});
