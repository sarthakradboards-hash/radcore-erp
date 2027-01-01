// Test round only (#1255): a waiting request whose GST can't be worked out stays in Approvals, to be rejected. Made-up data.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { APIRequestContext, Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { batchId, behind, BUYER, draftDelivery, ids, item, seed } from './o250.ts';
import { as, call, main, sql } from './o3.ts';
import { apiSignIn, changePerson, seedPerson, seedRole, stateFor } from './people.ts';
import { bothThemes, faults } from './rows.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000, expectedStatuses: [403, 422] });
test.describe.configure({ timeout: 400_000 });
const engine = () => test.info().project.name, say = (what: string, v: unknown) => console.log(`O1255 ${engine()} ${what} => ${JSON.stringify(v)}`), today = indiaDate(new Date());
const shot = async (page: Page, name: string) => { if (engine() !== 'webkit') await page.screenshot({ path: `e2e/shots/o1255-${name}-${engine()}.png` }); };
const look = async (page: Page, name: string) => { for (const width of [1366, 390, 320]) { await page.setViewportSize({ width, height: 800 }); await page.waitForTimeout(250); const f = await faults(page), side = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth); say(`${name} ${width}`, { f, side }); expect.soft(f, `${name} ${width}`).toEqual([]); expect.soft(side, `${name} ${width}`).toBeLessThanOrEqual(0); await shot(page, `${name}-${width}`); } await page.setViewportSize({ width: 1366, height: 800 }); await bothThemes(page); };
const limit = (r: APIRequestContext, creditLimit: string) => call(r, 'put', `/parties/${ids.buyer}/credit`, { id: ids.buyer, creditDays: 30, creditLimit, reason: 'E2E: terms' });
const q = (o: unknown) => encodeURIComponent(JSON.stringify(o));
const WHY = /GST can’t be worked out: .*No GST rate covers HSN 8714/;
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(500_000); await seed(browser, baseURL!); });

test('without a GST rate a waiting order, delivery and held bill stay listed with the reason, to be rejected only', async ({ page, browser, baseURL }) => {
  const free = item('free').id, batch = await batchId(free, 'B1'), line = { itemId: free, qty: '2', rate: '100.00', discountPercent: '0' };
  const d = await behind(browser, baseURL!, async (r) => {
    const delivery = await draftDelivery(r, [{ itemId: free, qty: '2', batch }]), make = async (itemId: string) => (await call<{ id: string }>(r, 'post', '/sales/orders', { partyId: ids.buyer, businessDate: today, notes: null, lines: [{ ...line, itemId }] })).id;
    const order = await make(free), plain = await make(item('plain').id); await limit(r, '1.00');
    for (const id of [order, plain]) await call(r, 'post', `/sales/orders/${id}/override`, { id }); await call(r, 'post', `/sales/deliveries/${delivery}/override`, { id: delivery });
    const held = (await call<{ orderId: string }>(r, 'post', '/sales/quick-bills/hold', { partyId: ids.buyer, businessDate: today, locationId: ids.store, notes: null, lines: [{ ...line, batches: [{ batchId: batch, qty: '2' }], serials: [] }], payments: [] })).orderId;
    return { delivery, order, plain, held };
  });
  const hsn = (code: string) => sql('update radcore.items set hsn = $2 where id = $1', [free, code], true);
  await hsn('8714');
  // The delivery says why, as the order does.
  await page.goto(`/sales/deliveries/${d.delivery}`); const note = main(page).locator('.admin-notice').filter({ hasText: 'No GST rate covers HSN 8714' }); await expect(note).toHaveCount(1, { timeout: 30_000 }); say('delivery note', await note.innerText()); await expect(note.getByRole('link')).toHaveAttribute('href', '/admin/gst-rates'); say('delivery', (await main(page).innerText()).slice(0, 600)); await look(page, 'delivery');
  await page.goto(`/sales/orders/${d.order}`); await expect(main(page).getByText(/No GST rate covers HSN 8714/).first()).toBeVisible(); say('order', (await main(page).innerText()).slice(0, 500));
  await page.goto('/sales/quick-bill'); const bills = page.locator('section[aria-labelledby="held-title"]'); await expect(bills.getByRole('row').filter({ hasText: BUYER })).toHaveCount(1, { timeout: 30_000 }); await expect(bills).toContainText('Waiting');
  // Approvals: all four are there, three with the reason; the count says so.
  await changePerson(page, (JSON.parse(readFileSync(stateFor('owner'), 'utf8')) as { cookies: Parameters<typeof changePerson>[1] }).cookies); await page.goto('/approvals'); const stuck = main(page).getByRole('row').filter({ hasText: WHY }), fine = main(page).getByRole('row').filter({ hasText: BUYER });
  await expect(stuck).toHaveCount(3, { timeout: 30_000 }); await expect(fine).toHaveCount(1); await expect(main(page).getByRole('heading', { name: 'Order overrides · 3' })).toBeVisible(); await expect(main(page).getByRole('heading', { name: 'Delivery overrides · 1' })).toBeVisible(); say('rows', await stuck.allInnerTexts()); await look(page, 'list');
  // Each opens with the reason and Reject alone.
  const panel = page.locator('.approvals-panel'), yes = panel.getByRole('button', { name: /^Approve/ }), no = panel.getByRole('button', { name: 'Reject', exact: true });
  for (const n of [0, 1, 2]) { await page.goto('/approvals'); await expect(stuck).toHaveCount(3); await stuck.nth(n).getByRole('button', { name: /^Review/ }).click(); await expect(no).toBeVisible(); await expect(panel.getByRole('alert')).toContainText(WHY); await expect(panel).toContainText(item('free').name); await page.waitForTimeout(800); await expect(yes).toHaveCount(0); say(`review ${n}`, (await panel.innerText()).slice(0, 700)); if (n === 0) await look(page, 'review'); }
  // A yes sent past the page is refused.
  const refused = await behind(browser, baseURL!, async (_, o) => { const list = (await (await o.get(`/api/approvals/sales-order-override?input=${q({ filter: {}, limit: 100 })}`)).json()) as { items: { id: string; recordId: string }[] }, id = list.items.find((i) => i.recordId === d.order)!.id, one = (await (await o.get(`/api/approvals/sales-order-override/${id}?input=${q({ id })}`)).json()) as { versionHash: string };
    const res = await o.post(`/api/approvals/sales-order-override/${id}/decision`, { data: { id, decision: 'approve', versionHash: one.versionHash }, headers: { 'idempotency-key': randomUUID(), origin: new URL(baseURL!).origin } }); return { status: res.status(), code: ((await res.json()) as { code: string }).code }; }); say('a yes by hand', refused); expect(refused).toEqual({ status: 422, code: 'no_gst_rate' });
  // Reject works: the first stuck order goes, and the others stay.
  await page.goto('/approvals'); await expect(stuck).toHaveCount(3); await stuck.first().getByRole('button', { name: /^Review/ }).click(); await no.click(); const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog')); await dialog.getByRole('textbox').fill('No rate for it yet'); await dialog.getByRole('button', { name: 'Reject', exact: true }).click(); await expect(dialog).toHaveCount(0); await expect(stuck).toHaveCount(2); await shot(page, 'rejected');
  // With the rate back the two read as before, and each can be approved.
  await hsn('4901'); await page.goto('/approvals'); await expect(fine).toHaveCount(3, { timeout: 30_000 }); await expect(stuck).toHaveCount(0);
  const delivery = fine.filter({ hasText: 'Delivery' }); await delivery.getByRole('button', { name: /^Review/ }).click(); await expect(yes).toBeVisible(); await expect(panel.getByRole('alert')).toHaveCount(0); say('review, rate back', (await panel.innerText()).slice(0, 500)); await yes.click(); await dialog.getByRole('button', { name: /^Approve/ }).click(); await expect(dialog).toHaveCount(0); await page.goto('/approvals'); await expect(fine).toHaveCount(2);
  await as(page, baseURL!, 'admin'); await page.goto(`/sales/orders/${d.order}`); await expect(main(page).getByRole('heading', { level: 1 })).toBeVisible(); await page.waitForTimeout(1000); say('the rejected order', (await main(page).innerText()).slice(0, 450));
});

test('an invoice draft whose goods another invoice has billed stays listed, to be rejected only', async ({ page, browser, baseURL }) => {
  const plain = item('plain').id, batch = await batchId(plain, 'B1');
  const draft = await behind(browser, baseURL!, async (r) => {
    await limit(r, '1000000.00'); const delivery = await draftDelivery(r, [{ itemId: plain, qty: '2', batch }]); await call(r, 'post', `/sales/deliveries/${delivery}/post`, { id: delivery });
    const at = await call<{ lines: { id: string }[] }>(r, 'get', `/sales/deliveries/${delivery}?input=${q({ id: delivery })}`), make = async () => (await call<{ id: string }>(r, 'post', '/sales/invoices', { partyId: ids.buyer, businessDate: today, notes: null, shipTo: null, lines: [{ deliveryLineId: at.lines[0]!.id, qty: '2' }] })).id;
    const one = await make(), two = await make(); await call(r, 'post', `/sales/invoices/${one}/override`, { id: one }); await call(r, 'post', `/sales/invoices/${two}/post`, { id: two }); return one;
  });
  await changePerson(page, (JSON.parse(readFileSync(stateFor('owner'), 'utf8')) as { cookies: Parameters<typeof changePerson>[1] }).cookies);
  await page.goto('/approvals'); const row = main(page).getByRole('row').filter({ has: page.getByRole('button', { name: /^(Review|Close): Invoice overrides/ }) }); await expect(row).toHaveCount(1, { timeout: 30_000 }); await expect(main(page).getByRole('alert')).toHaveCount(0); say('billed row', await row.innerText());
  const panel = page.locator('.approvals-panel'), no = panel.getByRole('button', { name: 'Reject', exact: true }); await row.getByRole('button', { name: /^Review/ }).click(); await expect(no).toBeVisible(); await page.waitForTimeout(1000); say('billed review', (await panel.innerText()).slice(0, 700)); await expect(panel.getByRole('alert')).toHaveCount(1); await expect(panel.getByRole('button', { name: /^Approve/ })).toHaveCount(0); await look(page, 'billed');
  await no.click(); const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog')); await dialog.getByRole('textbox').fill('Already billed'); await dialog.getByRole('button', { name: 'Reject', exact: true }).click(); await expect(dialog).toHaveCount(0); await page.goto('/approvals'); await page.waitForTimeout(2000); await expect(row).toHaveCount(0);
  await behind(browser, baseURL!, (r) => call(r, 'delete', `/sales/invoices/${draft}`, { id: draft }));
});

test('ordinary waiting orders, deliveries and invoices are listed for the Owner and for another approver, who can approve them', async ({ page, browser, baseURL }) => {
  await seedRole('appr_sales_other', 'E2E decides sales overrides', ['session:read', 'sales:read', 'sales:override']);
  const api = await apiSignIn(baseURL!, (await seedPerson('appr_sales_other')).email), other = (await api.storageState()).cookies; await api.dispose();
  const owner = (JSON.parse(readFileSync(stateFor('owner'), 'utf8')) as { cookies: typeof other }).cookies, plain = item('plain').id, batch = await batchId(plain, 'B1'), customer = `E2E Waiting ${randomUUID().slice(0, 6)}`;
  // A customer of its own, so only these three are counted.
  await behind(browser, baseURL!, async (r) => {
    const was = ids.buyer, { id } = await call<{ id: string }>(r, 'post', '/parties', { name: customer, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: '1 Road', addressLine2: null, city: 'Pune', pincode: '411001' });
    ids.buyer = id;
    try {
      await limit(r, '1000000.00'); const delivered = await draftDelivery(r, [{ itemId: plain, qty: '1', batch }]); await call(r, 'post', `/sales/deliveries/${delivered}/post`, { id: delivered });
      const at = await call<{ lines: { id: string }[] }>(r, 'get', `/sales/deliveries/${delivered}?input=${q({ id: delivered })}`), invoice = (await call<{ id: string }>(r, 'post', '/sales/invoices', { partyId: id, businessDate: today, notes: null, shipTo: null, lines: [{ deliveryLineId: at.lines[0]!.id, qty: '1' }] })).id;
      const delivery = await draftDelivery(r, [{ itemId: plain, qty: '1', batch }]), order = (await call<{ id: string }>(r, 'post', '/sales/orders', { partyId: id, businessDate: today, notes: null, lines: [{ itemId: plain, qty: '1', rate: '100.00', discountPercent: '0' }] })).id;
      await limit(r, '1.00'); await call(r, 'post', `/sales/orders/${order}/override`, { id: order }); await call(r, 'post', `/sales/deliveries/${delivery}/override`, { id: delivery }); await call(r, 'post', `/sales/invoices/${invoice}/override`, { id: invoice });
    } finally { ids.buyer = was; }
  });
  const row = main(page).getByRole('row').filter({ hasText: customer }), panel = page.locator('.approvals-panel'), yes = panel.getByRole('button', { name: /^Approve/ }), dialog = page.getByRole('dialog').or(page.getByRole('alertdialog'));
  for (const [who, cookies] of [['owner', owner], ['other', other]] as const) {
    await changePerson(page, cookies); await page.goto('/approvals'); await expect(row, who).toHaveCount(3, { timeout: 30_000 }); await expect(main(page).getByRole('alert')).toHaveCount(0); say(`waiting, ${who}`, await row.allInnerTexts()); await shot(page, `waiting-${who}`);
    for (const n of [0, 1, 2]) { await page.goto('/approvals'); await expect(row).toHaveCount(3); await row.nth(n).getByRole('button', { name: /^Review/ }).click(); await expect(panel).toContainText(item('plain').name); await expect(yes, `${who} ${n}`).toBeVisible(); await expect(panel.getByRole('alert')).toHaveCount(0); }
  }
  for (const left of [2, 1, 0]) { await page.goto('/approvals'); await expect(row).toHaveCount(left + 1); await row.first().getByRole('button', { name: /^Review/ }).click(); await yes.click(); await dialog.getByRole('button', { name: /^Approve/ }).click(); await expect(dialog).toHaveCount(0); }
  await page.goto('/approvals'); await page.waitForTimeout(2500); await expect(row).toHaveCount(0);
});
