// Test round only, never merged (RAD-278, #1308): batches filled oldest first, and what a count writes off. Made-up data.
import { randomUUID } from 'node:crypto';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { quantityString, unitPriceString } from '@radcore/lib-common';
import type { Locator, Page } from '@playwright/test';
import pg from 'pg';
import { postDocument, SOURCE_TABLE } from '../tools/stock-posting.ts';
import { expect, test } from './fixtures.ts';
import { btn, call, earlier, enc, faults, main, narrow, open, seedSales, sql, today } from './o3.ts';
import { stateFor } from './people.ts';
test.use({ actionTimeout: 15_000, storageState: stateFor('admin') });
test.describe.configure({ timeout: 240_000 });
const say = (what: string, v: unknown) => console.log(`OC4 ${test.info().project.name} ${what} => ${JSON.stringify(v)}`);
async function pick(page: Page, label: RegExp, text: string, within: Locator | Page = page) { const c = within.getByRole('combobox', { name: label }); await c.click(); await c.fill(text); await page.getByRole('option').filter({ hasText: text }).first().click(); }
/** One batch of an item into a place, by name and day. */
async function receive(itemId: string, locationId: string, batchNo: string, qty: string, day: string) {
  const app = new pg.Pool({ connectionString: process.env['E2E_DATABASE_URL']!, max: 1 });
  try {
    await runInTransaction(createDatabase(app), { readOnly: false, isolation: 'read committed' }, { kind: 'system', name: 'e2e-seed-stock', permissions: [] }, randomUUID(), (ctx) =>
      postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate: day, ins: [{ itemId, locationId, qty: quantityString().parse(qty), rate: unitPriceString().parse('500'), batches: [{ batchNo, qty: quantityString().parse(qty) }] }] }));
  } finally { await app.end(); }
}
let s: Awaited<ReturnType<typeof seedSales>>, name = '', worker = '', second = '';
const PLACE = () => `Bhiwandi central warehouse and returns processing store ${s.u}`;
// The newest batch is named to sort first (A1), so filling by name or by order typed would show.
test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(240_000); s = await seedSales(browser, baseURL!); name = String((await sql('select name from radcore.items where id = $1', [s.itemId]))[0]!['name']);
  await receive(s.itemId, s.locationId, 'A1', '10', today); second = `Second store ${s.u}`;
  const c = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! }); worker = `Nashik sheet metal and fabrication works ${s.u}`;
  const { id: partyId } = await call<{ id: string }>(c.request, 'post', '/parties', { name: worker, kinds: ['supplier'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: '9 Works Lane', addressLine2: null, city: 'Pune', pincode: '411026' });
  await call(c.request, 'post', '/stock/locations', { code: `JW-${s.u}`, name: `Out at the works ${s.u}`, kind: 'job_work', partyId }); const { id: there } = await call<{ id: string }>(c.request, 'post', '/stock/locations', { code: `SS-${s.u}`, name: second, kind: 'store' }); await receive(s.itemId, there, 'C1', '7', today); await c.close();
});
const held = async (page: Page) => (await call<{ batches: { batchNo: string | null; qty: string }[] }>(page.request, 'get', `/stock/on-hand?input=${enc({ itemId: s.itemId, locationId: s.locationId, limit: 50 })}`)).batches.map((b) => [b.batchNo, Number(b.qty)] as const);
const boxes = async (within: Locator) => { const all = within.getByLabel(/^From batch/); const out: [string, string][] = []; for (let i = 0; i < await all.count(); i++) out.push([await all.nth(i).evaluate((e) => (e as HTMLInputElement).labels![0]!.textContent ?? ''), await all.nth(i).inputValue()]); return out; };
const values = async (w: Locator) => (await boxes(w)).map((x) => x[1]);

/** The same walk on both forms: a quantity within the oldest, one over it, one over everything, a box written by hand, and the quantity changed after. */
async function walk(page: Page, where: string, line: Locator) {
  const qty = line.getByLabel('Quantity', { exact: true }), old = (await held(page))[0]![1], all = (await held(page)).reduce((n, b) => n + b[1], 0);
  say(`${where}: what is here`, await held(page));
  const want = async (n: number, v: string[], why: string) => { await qty.fill(String(n)); await expect.soft.poll(() => values(line), { message: `${where}: ${why}` }).toEqual(v); say(`${where}: ${why}, ${n}`, await boxes(line)); };
  await want(3, ['3', ''], 'within the oldest'); await want(old + 4, [String(old), '4'], 'spread, oldest first'); await want(all + 5, [String(old), '10'], 'more than there is'); await expect.soft(line.getByText(/5/).first()).toBeVisible(); say(`${where}: what it says when short`, await line.getByRole('status').allInnerTexts());
  await want(6, ['6', ''], 'back down');
  // Written by hand: the newest takes 2, and a new quantity keeps them.
  await line.getByLabel(/^From batch A1/).fill('2'); await line.getByLabel(/^From batch B1/).fill('4'); expect.soft(await values(line), `${where}: what is typed stays`).toEqual(['4', '2']);
  await page.waitForTimeout(700); expect.soft(await values(line), `${where}: still as typed`).toEqual(['4', '2']);
  say(`${where}: written by hand`, await boxes(line));
}

test('quick bill fills the oldest batch first, stays changeable and saves what it shows', async ({ page }) => {
  await open(page, '/sales/quick-bill'); await page.getByLabel('Goods leave from').selectOption({ label: PLACE() });
  const find = page.getByRole('searchbox', { name: 'Search or scan' }); await find.fill(`OD-${s.u}`); await find.press('Enter');
  const line = page.getByRole('group', { name }); await expect(line).toBeVisible(); await expect(line.getByLabel(/^From batch/)).toHaveCount(2);
  say('quick bill as it opens', { qty: await line.getByLabel('Quantity', { exact: true }).inputValue(), boxes: await boxes(line) });
  // To a place with one batch, where nothing is asked, and back: the boxes fill again.
  await line.getByLabel('Quantity', { exact: true }).fill('5'); await page.getByLabel('Goods leave from').selectOption({ label: second }); await expect(line.getByLabel(/^From batch/)).toHaveCount(0); await page.getByLabel('Goods leave from').selectOption({ label: PLACE() }); await expect.soft.poll(() => values(line), { message: 'quick bill: after a change of place and back' }).toEqual(['5', '']); say('quick bill: place changed and back', await boxes(line));
  await walk(page, 'quick bill', line); await narrow(page); await page.setViewportSize({ width: 360, height: 740 }); say('quick bill at 360, faults', await faults(page)); await page.setViewportSize({ width: 1280, height: 800 });
  // 6 as filled by hand 4 + 2, sold for cash to the counter customer.
  const sent: string[] = []; page.on('request', (r) => { if (r.method() === 'POST' && /quick-bills$/.test(r.url())) sent.push(r.postData() ?? ''); });
  const before = await held(page); const customer = page.getByRole('combobox', { name: 'Named customer' }); await customer.fill(s.DEALER); await page.getByRole('option').filter({ hasText: s.DEALER }).first().click(); await expect(line.getByLabel('Rate before GST')).not.toHaveValue(''); expect.soft(await values(line), 'choosing the customer leaves the boxes').toEqual(['4', '2']);
  await btn(page, 'Go to payment').click(); await expect(page.getByRole('heading', { name: 'Payment', exact: true, level: 2 })).toBeVisible(); await btn(page, 'Add cash').click(); await btn(page, 'Validate').click();
  const done = page.getByRole('heading', { name: /^Bill / }); const ok = await done.waitFor({ timeout: 20_000 }).then(() => true, () => false);
  say('quick bill saved', { ok, alerts: await page.getByRole('alert').allInnerTexts(), sent: sent.map((x) => x.match(/"batches":\[[^\]]*\]/)?.[0]), before, after: await held(page) });
  expect.soft(ok, 'the bill is saved').toBe(true); expect.soft(await held(page), 'the books took 4 and 2').toEqual([[before[0]![0], before[0]![1] - 4], [before[1]![0], before[1]![1] - 2]]);
});

test('two lines of one item on a job work challan share the batches, and it saves', async ({ page }) => {
  await receive(s.itemId, s.locationId, 'A1', '2', today).catch((e: unknown) => say('top up', String(e)));
  const now = await held(page); const old = now[0]![1]; say('before the challan', now);
  await open(page, '/stock/job-work/new'); await page.getByLabel('Sent from', { exact: true }).selectOption({ label: PLACE() }); await pick(page, /^Job worker/, worker);
  const one = page.getByRole('group', { name: /^Line 1\b/ }), two = page.getByRole('group', { name: /^Line 2\b/ }); await pick(page, /^Item/, `OD-${s.u}`, one); await expect(one.getByLabel(/^From batch/)).toHaveCount(now.length);
  await one.getByLabel('Quantity', { exact: true }).fill(String(old - 1)); await expect.soft.poll(() => values(one)).toEqual([String(old - 1), ...now.slice(1).map(() => '')]);
  await page.getByLabel('Sent from', { exact: true }).selectOption({ label: second }); await one.getByLabel('Quantity', { exact: true }).fill('4'); await expect.soft.poll(() => boxes(one), { message: 'challan: the other place' }).toEqual([[expect.stringContaining('C1') as unknown as string, '4']]); await page.getByLabel('Sent from', { exact: true }).selectOption({ label: PLACE() }); await one.getByLabel('Quantity', { exact: true }).fill(String(old - 1)); await expect.soft.poll(() => values(one), { message: 'challan: back again' }).toEqual([String(old - 1), ...now.slice(1).map(() => '')]); say('challan: place changed and back', await boxes(one));
  await btn(page, 'Add a line').click().catch(async () => { say('buttons', await main(page).getByRole('button').allInnerTexts()); }); await pick(page, /^Item/, `OD-${s.u}`, two); await expect(two.getByLabel(/^From batch/)).toHaveCount(now.length); await two.getByLabel('Quantity', { exact: true }).fill('3');
  await expect.soft.poll(() => values(two), { message: 'line 2 takes the 1 left of the oldest, then the next' }).toEqual(['1', '2', ...now.slice(2).map(() => '')]); say('two lines', { one: await boxes(one), two: await boxes(two) });
  // By hand: the first line gives two back to the oldest; the second follows, and is then written over.
  await one.getByLabel('Quantity', { exact: true }).fill(String(old - 3)); await expect.soft.poll(() => values(two), { message: 'line 2 follows line 1' }).toEqual(['3', ...now.slice(1).map(() => '')]);
  await two.getByLabel(/^From batch B1/).fill('1'); await two.getByLabel(/^From batch A1/).fill('2'); await page.waitForTimeout(700); expect.soft((await values(two)).slice(0, 2)).toEqual(['1', '2']);
  await narrow(page); await page.setViewportSize({ width: 360, height: 740 }); say('challan at 360, faults', await faults(page)); await page.setViewportSize({ width: 1280, height: 800 });
  await btn(page, 'Send and number it').click(); await page.waitForURL(/\/stock\/job-work\/[0-9a-f-]{36}$/, { timeout: 20_000 }).catch(() => undefined); const after = await held(page);
  say('challan saved', { url: new URL(page.url()).pathname.replace(/[0-9a-f-]{36}/, 'id'), alerts: await page.getByRole('alert').allInnerTexts(), now, after, page: (await main(page).innerText()).match(/[AB]1 \([^)]*\)/g) });
  await expect.soft(page).toHaveURL(/\/stock\/job-work\/[0-9a-f-]{36}$/); expect.soft(after.map((b) => b[1]), 'the books').toEqual([old - (old - 3) - 1, now[1]![1] - 2, ...now.slice(2).map((b) => b[1])]);
});

test('sending a count names every batch it has at 0 that the books hold, in the window and in the review', async ({ page, browser, baseURL }) => {
  const SAID = 'Not counted, or counted as 0. Approving the count writes these off as zero:'; const now = await held(page); say('before the count', now);
  const a1 = String((await sql('select b.id from radcore.batches b where b.item_id = $1 and b.batch_no = $2', [s.itemId, 'A1']))[0]!['id']);
  const add = async (lines: [string, string][]) => (await call<{ id: string }>(page.request, 'post', '/stock/counts', { locationId: s.locationId, countedAt: new Date().toISOString(), businessDate: today, reason: 'E2E: shelf count',
    lines: lines.map(([batchId, qty]) => ({ itemId: s.itemId, batchId, qty, serials: [] })) })).id;
  const full = now.map((b) => [b[0] === 'A1' ? a1 : s.batchId, String(b[1])] as [string, string]), dialog = page.getByRole('dialog');
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! }), o = await owner.newPage();
  for (const [kind, lines, gone] of [['all counted', full, []], ['A1 left out', full.filter((l) => l[0] !== a1), ['A1']], ['B1 counted as 0', full.map((l): [string, string] => [l[0], l[0] === a1 ? l[1] : '0']), ['B1']], ['both at 0', full.map((l): [string, string] => [l[0], '0']), ['A1', 'B1']]] as [string, [string, string][], string[]][]) {
    const id = await add(lines); await open(page, `/stock/counts/${id}`); await btn(page, 'Send for approval').click(); await expect(dialog).toBeVisible(); await page.waitForTimeout(300);
    const list = await dialog.getByRole('listitem').allInnerTexts(); say(`${kind}: the window`, { said: await dialog.getByText(SAID).count(), list });
    expect.soft(list.map((x) => x.match(/batch (\S+):/)?.[1]).sort(), `${kind}: the window names`).toEqual(gone); expect.soft(await dialog.getByText(SAID).count()).toBe(gone.length === 0 ? 0 : 1);
    for (const g of gone) expect.soft(list.join(' | ')).toContain(`batch ${g}: ${now.find((b) => b[0] === g)![1]} in the books`);
    if (kind === 'both at 0') { await narrow(page); await page.setViewportSize({ width: 320, height: 640 }); say('the window at 320', await dialog.evaluate((d) => ({ wide: d.scrollWidth - d.clientWidth, right: Math.round(d.getBoundingClientRect().right), button: Array.from(d.querySelectorAll('button')).map((b) => `${b.textContent ?? ''} ${Math.round(b.getBoundingClientRect().bottom)}`), tall: d.scrollHeight - d.clientHeight }))); await page.setViewportSize({ width: 1280, height: 800 }); }
    await dialog.getByRole('button', { name: 'Send for approval' }).click(); await expect(dialog).toHaveCount(0);
    await open(o, '/stock/approvals'); const region = o.getByRole('region', { name: 'Counts' }); await region.getByRole('row').filter({ has: o.locator(`a[href="/stock/counts/${id}"]`) }).getByRole('button', { name: /^Review/ }).click(); await expect(region.getByRole('heading', { level: 3, name: /^Asked by / })).toBeVisible(); await expect(region.getByRole('button', { name: 'Approve and post' })).toBeVisible(); await o.waitForLoadState('networkidle');
    const seen = (await region.getByRole('listitem').allInnerTexts()).filter((x) => x.includes('in the books')); say(`${kind}: the review`, { said: await region.getByText(SAID).count(), seen }); expect.soft(seen.map((x) => x.match(/batch (\S+):/)?.[1]).sort(), `${kind}: the review names`).toEqual(gone);
    if (kind === 'both at 0') { await narrow(o); await o.setViewportSize({ width: 360, height: 740 }); say('the review at 360, faults', await faults(o)); await o.setViewportSize({ width: 1280, height: 800 }); }
    if (kind === 'A1 left out') { await region.getByRole('button', { name: 'Approve and post' }).click(); await o.getByRole('dialog').getByRole('button', { name: 'Approve and post' }).click(); await expect(o.getByRole('dialog')).toHaveCount(0); const after = await held(page); say('approved: A1 is written off', after); expect.soft(after.filter((b) => b[0] === 'A1' && b[1] !== 0)).toEqual([]); await receive(s.itemId, s.locationId, 'A1', String(now.find((b) => b[0] === 'A1')![1]), today); say('and put back', await held(page)); }
    else await call(page.request, 'delete', `/stock/counts/${id}`, { id });
  }
  await owner.close(); void earlier;
});
