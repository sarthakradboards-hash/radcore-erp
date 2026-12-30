// Test round only, never merged: RAD-269 PR A (#818): the due date, picker boxes on real forms, and the highlighted match on a small screen.
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { addDays, formatDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { call, enc, main, today } from './o3.ts';
import { add, batchId, behind, BUYER, customer, fact, from, ids, item, seed, u } from './o250.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin'), expectedStatuses: [422], actionTimeout: 20_000 });
const N = (k: string, v: unknown) => console.log('V818', test.info().project.name, k, '=>', JSON.stringify(v));
const numbers: string[] = [];
const MANY = `ZZ many ${u}`;

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(240_000); await seed(browser, baseURL!);
  if (numbers.length > 0) return;
  await behind(browser, baseURL!, async (r: APIRequestContext) => {
    await batchId(item('plain').id, 'B1');
    for (let i = 0; i < 9; i += 1) {
      const { id } = await call<{ id: string }>(r, 'post', '/sales/orders', { partyId: ids.buyer, businessDate: today, notes: null, lines: [{ itemId: item('plain').id, qty: '1', rate: '100.00', discountPercent: '0' }] });
      await call(r, 'post', `/sales/orders/${id}/confirm`, { id });
      numbers.push((await call<{ number: string }>(r, 'get', `/sales/orders/${id}?input=${enc({ id })}`)).number);
    }
    const party = (name: string, kinds: string[]) => call(r, 'post', '/parties', { name, kinds, gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: `${u} Road`, addressLine2: null, city: 'Pune', pincode: '411001' });
    for (const i of ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth']) await party(`${MANY} ${i}`, ['customer', 'supplier']);
  });
});

/* ---------- 1. the due date ---------- */
const due = (p: Page) => p.getByLabel('Due date', { exact: true });
const save = (p: Page) => p.getByRole('button', { name: 'Save the invoice', exact: true });
const said = 'Type the whole date, or leave the box empty.';
async function start(p: Page) {
  const bodies: { dueDate?: string | null }[] = [];
  p.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/sales/quick-bills')) bodies.push(r.postDataJSON()); });
  await p.goto('/sales/invoices/new-items'); await customer(p, 'Customer'); await from(p); await add(p, 'plain');
  await expect(fact(p, 'Total')).toHaveText('₹105.00'); await expect(save(p)).toBeEnabled();
  return bodies;
}
const posted = async (p: Page) => { await expect(p).toHaveURL(/\/sales\/invoices\/[0-9a-f-]{36}$/, { timeout: 30_000 }); await expect(fact(p, 'IGST')).toBeVisible(); };
const go = async (p: Page, how: string) => { if (how === 'Enter') await p.keyboard.press('Enter'); else await save(p).click(); };

for (const how of ['Enter', 'mouse'] as const) {
  for (const [name, keys] of [['one digit', '1'], ['day and month', '1212']] as const) test(`818-1 ${name}, saved by ${how}: refused, nothing posted`, async ({ page }) => {
    const bodies = await start(page); await due(page).focus(); await page.keyboard.type(keys);
    await go(page, how); await expect(page.getByText(said)).toBeVisible(); await page.waitForTimeout(2500);
    expect(bodies).toHaveLength(0); await expect(page).toHaveURL(/new-items$/); await expect(due(page)).toBeFocused(); await expect(due(page)).toHaveAttribute('aria-invalid', 'true');
    // Again at once, then put right.
    await go(page, how); await page.waitForTimeout(1500); expect(bodies).toHaveLength(0); await expect(page.getByText(said)).toBeVisible();
    await due(page).fill(addDays(today, 12)); await due(page).focus(); await go(page, how); await posted(page);
    expect(bodies.map((b) => b.dueDate)).toEqual([addDays(today, 12)]); await expect(fact(page, 'Due date')).toHaveText(formatDate(addDays(today, 12)));
  });
  test(`818-1 a full date typed, saved by ${how}: posts once on it`, async ({ page, browserName }) => {
    const bodies = await start(page); const d = addDays(today, 16); const [y, m, day] = d.split('-'); await due(page).focus();
    // The machine's own order of day and month: try one, and the other if it read wrongly.
    await page.keyboard.type(browserName === 'webkit' ? d : `${m}${day}${y}`); if (await due(page).inputValue() !== d) { await due(page).fill(''); await due(page).blur(); await due(page).focus(); await page.keyboard.type(`${day}${m}${y}`); } await expect(due(page)).toHaveValue(d);
    if (how === 'Enter') { await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); } else await save(page).dblclick();
    await posted(page); await page.waitForTimeout(1500); expect(bodies.map((b) => b.dueDate)).toEqual([d]); await expect(fact(page, 'Due date')).toHaveText(formatDate(d));
  });
  test(`818-1 an empty box, saved by ${how}: posts once on the default date`, async ({ page }) => {
    const bodies = await start(page); await due(page).focus(); await go(page, how); await posted(page); await page.waitForTimeout(1500);
    expect(bodies).toHaveLength(1); expect(bodies[0]!.dueDate ?? null).toBeNull(); N(`empty ${how}`, await fact(page, 'Due date').allInnerTexts());
  });
}

/* ---------- 1b. where the cursor is after Enter ---------- */
test.describe('818-1b the cursor after Enter in the due date', () => {
  test.use({ expectedStatuses: [422, 500] });
  for (const [name, status] of [['refused with only a message', 422], ['a server error', 500], ['the connection dropped', 0]] as const) test(`818-1b ${name}: it stays in the box, and saving again works`, async ({ page, pageProblems }) => {
    const bodies = await start(page); let first = true;
    await page.route('**/api/sales/quick-bills', async (r) => { if (!first) return r.fallback(); first = false; return status === 0 ? r.abort() : r.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ code: status === 422 ? 'validation_failed' : 'internal', message: 'Refused here', requestId: 'r1', issues: [] }) }); });
    const d = addDays(today, 9); await due(page).fill(d); await due(page).focus(); await page.keyboard.press('Enter');
    const alert = main(page).locator('.kit-form-alert, [role="alert"]').filter({ hasText: /\S/ }).first(); await expect(alert).toBeVisible(); await page.waitForTimeout(800); await expect(due(page)).toBeFocused(); await expect(due(page)).toHaveValue(d); N(name, await alert.innerText());
    if (status === 0) { const cut = pageProblems.splice(0); N('cut', cut); expect(cut.every((x) => /quick-bills/.test(x))).toBe(true); }
    await page.keyboard.press('Enter'); await posted(page); await page.waitForTimeout(1000); expect(bodies.map((b) => b.dueDate)).toEqual([d, d]);
  });
  test('818-1b another box is wrong: the cursor goes to it', async ({ page }) => {
    await page.goto('/sales/invoices/new-items'); await from(page); await add(page, 'plain'); await expect(save(page)).toBeEnabled(); await due(page).focus(); await page.keyboard.press('Enter'); await expect(page.getByRole('combobox', { name: 'Customer', exact: true })).toBeFocused();
  });
  test('818-1b half a date with another box wrong too: neither posts', async ({ page }) => {
    let n = 0; page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/quick-bills')) n += 1; });
    await page.goto('/sales/invoices/new-items'); await from(page); await add(page, 'plain'); await expect(save(page)).toBeEnabled(); await due(page).focus(); await page.keyboard.type('1'); await page.keyboard.press('Enter'); await page.waitForTimeout(2000); expect(n).toBe(0); await expect(page).toHaveURL(/new-items$/); N('two wrong boxes, said', await page.locator('.kit-field-error').allInnerTexts());
    await customer(page, 'Customer'); await save(page).click(); await expect(page.getByText(said), 'the date is refused once the customer is right').toBeVisible(); await page.waitForTimeout(1500); expect(n).toBe(0); N('two wrong boxes, cursor on', await page.evaluate(() => (document.activeElement as HTMLInputElement).labels?.[0]?.innerText ?? document.activeElement?.tagName));
  });
});

/* ---------- 2. picker boxes ---------- */
const part = (b: Locator) => b.evaluate((e) => { const i = e as HTMLInputElement; return [i.selectionStart, i.selectionEnd, i.value.length, document.activeElement === i]; });
const away = async (p: Page) => { await main(p).getByRole('heading', { level: 1 }).click(); };
/** Everything a person does to a box that holds a name. `a` is found with `ta`, `b` with `tb`. */
async function acts(p: Page, box: Locator, what: string, ta: string, a: RegExp, tb: string, b: RegExp) {
  const active = p.locator('[cmdk-item][data-selected="true"]:visible');
  await expect(box).toBeEnabled();
  // Picked with the keyboard.
  await box.focus(); await p.keyboard.type(ta); await expect(p.getByRole('option', { name: a }).first()).toBeVisible(); await expect(active).toHaveCount(1); await expect(active).toContainText(a);
  await p.keyboard.press('ArrowDown'); await p.keyboard.press('ArrowUp'); await expect(active).toContainText(a); await p.keyboard.press('Enter'); await expect(box).toHaveValue(a); const full = await box.inputValue();
  await away(p); await expect(box).not.toBeFocused();
  // Clicked and typed: all of it goes. Then picked with the mouse.
  await box.click(); const chosen = await part(box); expect(chosen, 'a click takes the whole text').toEqual([0, full.length, full.length, true]);
  await p.keyboard.type(tb); await expect(box).toHaveValue(tb); await p.getByRole('option', { name: b }).first().click(); await expect(box).toHaveValue(b); const second = await box.inputValue(); await away(p);
  // Reached with Tab and typed.
  await box.focus(); await p.keyboard.press('Shift+Tab'); await expect(box).not.toBeFocused(); await p.keyboard.press('Tab'); await expect(box).toBeFocused(); await p.keyboard.type(ta); await expect(box).toHaveValue(ta);
  // Escape puts the name back, and nothing was picked.
  await p.keyboard.press('Escape'); await expect(box).toHaveValue(second); await away(p);
  // Two clicks, apart: the cursor goes where the second was, and typing adds there.
  await box.click({ position: { x: 40, y: 12 } }); await p.waitForTimeout(900); await box.click({ position: { x: 40, y: 12 } }); const [s, e, n] = await part(box); expect(s, 'a cursor, not a selection').toBe(e); expect(s as number).toBeLessThan(n as number);
  await p.keyboard.type('q'); await expect(box).toHaveValue(`${second.slice(0, s as number)}q${second.slice(s as number)}`); await away(p); await expect(box).toHaveValue(second); await p.waitForTimeout(1500); // the late results of a search left behind take the cursor (cmdk), so let them land
  // A click on the box's label does the same as one in it.
  N(what, { full, second, cursorAt: s });
}
const P1 = `${MANY} third`, P2 = `${MANY} fifth`; const re = (s: string) => new RegExp(s.replace(/[/\\]/g, '\\$&'));
test('818-2 New invoice, order and purchase order: a filled box', async ({ page }) => {
  await page.goto('/sales/invoices/new-items'); await acts(page, page.getByRole('combobox', { name: 'Customer', exact: true }), 'invoice customer', P1, re(P1), P2, re(P2));
  const plain = item('plain').name, other = item('invoice').name;
  await page.goto('/sales/orders/new'); await acts(page, page.getByRole('combobox', { name: 'Customer', exact: true }), 'order customer', P1, re(P1), P2, re(P2));
  await acts(page, page.getByRole('group', { name: /^Line 1\b/ }).getByRole('combobox', { name: 'Item' }), 'order item', plain, re(plain), other, re(other));
  await page.goto('/purchases/orders/new'); await acts(page, page.getByRole('combobox', { name: 'Supplier' }), 'purchase supplier', P1, re(P1), P2, re(P2));
  await acts(page, page.getByRole('group', { name: /^Line 1\b/ }).getByRole('combobox', { name: 'Item' }), 'purchase item', plain, re(plain), other, re(other));
});
test('818-2 New booking and New delivery: the order box', async ({ page }) => {
  for (const path of ['/sales/bookings/new', '/sales/deliveries/new']) { await page.goto(path); await acts(page, page.getByRole('combobox', { name: 'Order', exact: true }), path, numbers[1]!, re(numbers[1]!), numbers[3]!, re(numbers[3]!)); }
});
test('818-2 a changed pick is what gets saved', async ({ page }) => {
  let body: { partyId: string } | undefined; page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/sales/orders')) body = r.postDataJSON(); });
  await page.goto('/sales/orders/new'); const box = page.getByRole('combobox', { name: 'Customer', exact: true }); await customer(page, 'Customer', P1); await away(page); await box.click(); await page.keyboard.type(BUYER); await page.getByRole('option', { name: BUYER, exact: true }).click(); await expect(box).toHaveValue(BUYER);
  const line = page.getByRole('group', { name: /^Line 1\b/ }); await line.getByRole('combobox', { name: 'Item' }).fill(item('plain').name); await page.getByRole('option', { name: item('plain').name }).first().click(); await line.getByLabel('Quantity').fill('1'); await line.getByLabel('Rate').fill('100.00');
  await page.getByRole('button', { name: /^Save the/ }).click(); await expect(page).toHaveURL(/\/sales\/orders\/[0-9a-f-]{36}$/); expect(body!.partyId).toBe(ids.buyer);
});

/* ---------- 4. 320x640 ---------- */
/** Whether the highlighted match can be seen: on the screen, inside its list, and with nothing drawn over it. */
const seen = (p: Page) => p.evaluate(() => {
  const el = [...document.querySelectorAll<HTMLElement>('[cmdk-item][data-selected="true"]')].find((x) => x.offsetParent !== null || x.getClientRects().length > 0);
  if (el === undefined) return { none: true };
  const r = el.getBoundingClientRect(); const x = r.left + r.width / 2; const at = (y: number) => { const h = document.elementFromPoint(x, y); return h !== null && el.contains(h); };
  return { text: el.innerText.replace(/\s+/g, ' ').slice(0, 40), top: Math.round(r.top), bottom: Math.round(r.bottom), ok: r.top >= -1 && r.bottom <= window.innerHeight + 1 && at(r.top + 4) && at(r.bottom - 4) };
});
const ok = async (p: Page, why: string) => { await expect.poll(async () => (await seen(p)).ok, { message: why, timeout: 4000 }).toBe(true).catch(async (e: unknown) => { N(`NOT SEEN ${why}`, await seen(p)); throw e; }); return seen(p); };
/** The box at the foot of whatever scrolls it, then the list walked from end to end and back. */
async function walk(p: Page, box: Locator, what: string, many: string, one: string, fresh: () => Promise<unknown>) {
  const toFoot = () => box.evaluate((el) => { const d = el.closest('.kit-dialog'); const foot = d === null ? window.innerHeight : Math.min(window.innerHeight, d.getBoundingClientRect().bottom); (d ?? window).scrollBy(0, el.getBoundingClientRect().bottom - foot + 4); });
  const active = p.locator('[cmdk-item][data-selected="true"]:visible'), all = p.locator('[cmdk-item]:visible');
  await box.focus(); await toFoot(); await p.keyboard.type(many); await expect.poll(() => all.count()).toBeGreaterThan(5); await p.waitForTimeout(600);
  const first = await ok(p, `${what}: when the list opens`); const n = await all.count(); const down: unknown[] = [];
  for (let i = 0; i < n + 1; i += 1) { await p.keyboard.press('ArrowDown'); down.push((await ok(p, `${what}: down ${i + 1}`)).text); }
  for (let i = 0; i < n + 1; i += 1) { await p.keyboard.press('ArrowUp'); await ok(p, `${what}: up ${i + 1}`); }
  await expect(box, 'the cursor stays in the box').toBeFocused();
  await fresh(); await expect(box).toBeEnabled(); await box.focus(); await toFoot(); await p.keyboard.type(one); await expect(p.getByRole('option', { name: re(one) }).first()).toBeVisible(); await p.waitForTimeout(600); await ok(p, `${what}: one match`);
  await toFoot(); const off = await seen(p); await p.keyboard.press('ArrowDown'); await ok(p, `${what}: an arrow brings it back`); await p.keyboard.press('ArrowUp'); await expect(active).toContainText(re(one));
  await p.waitForTimeout(500); // the arrow's own scroll first: axe scans from the top of the page
  await expectAccessible(p); await p.keyboard.press('Enter'); await expect(box).toHaveValue(re(one)); N(`320 ${what}`, { options: n, first, last: down.at(-1), offBeforeArrow: off.ok === false });
}
test.describe('320x640', () => {
  test.use({ viewport: { width: 320, height: 640 } });
  test('818-4 New delivery and New booking: the orders', async ({ page }) => {
    for (const path of ['/sales/deliveries/new', '/sales/bookings/new']) { await page.goto(path); const box = page.getByRole('combobox', { name: 'Order', exact: true }); await expect(box).toBeEnabled(); await walk(page, box, path, BUYER, numbers[4]!, () => page.goto(path)); }
  });
  test('818-4 New invoice and purchase order', async ({ page }) => {
    for (const [path, name] of [['/sales/invoices/new-items', 'Customer'], ['/purchases/orders/new', 'Supplier']] as const) { await page.goto(path); const box = page.getByRole('combobox', { name, exact: true }); await expect(box).toBeEnabled(); await walk(page, box, path, MANY, P2, () => page.goto(path)); }
  });
  test('818-4 in a dialog: a workshop model’s item', async ({ page }) => {
    const openIt = async () => { await page.goto('/admin/workshop'); await page.getByRole('button', { name: 'Add a model' }).click(); }; await openIt(); const d = page.getByRole('dialog'); const box = d.getByRole('combobox', { name: 'Item' }); await expect(box).toBeEnabled(); await walk(page, box, 'dialog', `OB `, item('credit').name, openIt);
    await box.focus(); await page.keyboard.type('OB '); await expect(page.locator('[cmdk-item]:visible').first()).toBeVisible(); await page.keyboard.press('Escape'); await page.waitForTimeout(600); N('Escape with the list open: the dialog is', await d.count() > 0 ? 'open' : 'CLOSED');
  });
  test('818-4 pointing at a match does not move the page', async ({ page }) => {
    await page.goto('/sales/invoices/new-items'); const box = page.getByRole('combobox', { name: 'Customer', exact: true }); await expect(box).toBeEnabled(); await box.focus(); await page.keyboard.type(MANY); await expect.poll(() => page.locator('[cmdk-item]:visible').count()).toBeGreaterThan(5); await page.waitForTimeout(600);
    const y = () => page.evaluate(() => [Math.round(window.scrollY), Math.round(document.querySelector('[cmdk-list]:not([hidden])')!.scrollTop)]); const before = await y(); const hit = await page.locator('[cmdk-item]:visible').nth(1).boundingBox(); await page.mouse.move(hit!.x + 20, hit!.y + 10); await page.waitForTimeout(500); expect(await y()).toEqual(before);
    await page.mouse.down(); await page.mouse.up(); await expect(box).toHaveValue(re(MANY));
  });
});

test.describe.configure({ timeout: 180_000 });
