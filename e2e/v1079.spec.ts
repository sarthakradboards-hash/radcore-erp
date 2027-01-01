// Test round only, never merged (radcore-erp#1079): posted documents keep the item name they posted under. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { as, call, enc, main, today } from './o3.ts';
import { apiSignIn, seedPerson } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] } });
test.describe.configure({ timeout: 300_000 });
const u = randomUUID().slice(0, 5).toUpperCase();
const OLD = `OLDN${u}`, NEW = `NEWN${u}`, TWO = `TWON${u}`, ALL = [OLD, NEW, TWO];
const say = (what: string, v: unknown) => console.log(`O1079 ${what} => ${JSON.stringify(v)}`);
let r: APIRequestContext, o: APIRequestContext;
const get = <T>(path: string, input: object) => call<T>(r, 'get', `${path}?input=${enc(input)}`);
const make = async (path: string, data: object) => (await call<{ id: string }>(r, 'post', path, data)).id;
/** The owner approves what waits for this record. */
async function approve(kind: string, recordId: string) {
  const { id } = (await call<{ items: { id: string; recordId: string }[] }>(o, 'get', `/approvals/${kind}?input=${enc({ filter: {}, limit: 100 })}`)).items.find((p) => p.recordId === recordId)!;
  const { versionHash } = await call<{ versionHash: string }>(o, 'get', `/approvals/${kind}/${id}?input=${enc({ id })}`); await call(o, 'post', `/approvals/${kind}/${id}/decision`, { id, decision: 'approve', versionHash });
}
async function pdfText(path: string, paper: 'a4' | 'thermal80') {
  const res = await r.get(`/api${path}/pdf?input=${enc({ paper })}`), body = await res.body(); expect(res.status(), `${path} ${body.subarray(0, 300).toString()}`).toBe(200);
  const lib = '/tmp/pdfread/node_modules/pdfjs-dist/legacy/build/pdf.mjs'; const js = (await import(lib)) as { getDocument: (x: unknown) => { promise: Promise<{ numPages: number; getPage: (n: number) => Promise<{ getTextContent: () => Promise<{ items: { str: string }[] }> }> }> } };
  const doc = await js.getDocument({ data: new Uint8Array(body), verbosity: 0 }).promise; let t = ''; for (let p = 1; p <= doc.numPages; p++) t += (await (await doc.getPage(p)).getTextContent()).items.map((i) => i.str).join(''); return t.replace(/\s+/g, '');
}
const named = (t: string) => ALL.filter((x) => t.includes(x));
/** The names on a document's page, and on its printout where it has one. */
async function shows(page: Page, what: string, want: string[] | null, url: string, pdf?: string) {
  await page.goto(url); await expect(main(page).getByText(`SK${u}`, { exact: false }).first(), what).toBeVisible();
  const on: Record<string, string[]> = { page: named(await main(page).innerText()) }; if (pdf !== undefined) for (const paper of ['a4', 'thermal80'] as const) on[paper] = named(await pdfText(pdf, paper));
  say(what, on); if (want !== null) for (const [k, v] of Object.entries(on)) expect.soft(v, `${what}, ${k}`).toEqual(want);
}
const rename = async (id: string, name: string) => { const res = await r.patch(`/api/items/${id}`, { data: { id, name }, headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT']}` } }); expect(res.status(), await res.text()).toBe(200); };
const party = (name: string, kinds: string[]) => make('/parties', { name: `${name} ${u}`, kinds, gstin: null, pan: null, composition: false, stateCode: '27', phone: null, email: null, addressLine1: '1 Test Road', addressLine2: null, city: 'Pune', pincode: '411001' });

test.afterAll(async () => { await r.dispose(); await o.dispose(); });
test('1079 an item renamed twice: posted documents keep their name, drafts and new ones take today’s', async ({ page, baseURL }) => {
  o = await apiSignIn(baseURL!, (await seedPerson('owner', { name: `N owner ${u}` })).email); r = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `N setup ${u}` })).email); await openYearFor(today);
  await call(r, 'put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
  const categoryId = await make('/item-categories', { name: `N goods ${u}` }), place = await make('/stock/locations', { code: `N-${u}`, name: `N store ${u}`, kind: 'store' }), rejects = await make('/stock/locations', { code: `NR-${u}`, name: `N rejects ${u}`, kind: 'rejected' });
  const item = await make('/items', { sku: `SK${u}`, name: OLD, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: '100' });
  const batch = (await receiveStock([{ itemId: item, qty: '100', rate: '100' }], place, today))[item]!;
  const list = await call<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `N list ${u}`, taxInclusive: false }); await call(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: [{ itemId: item, rate: '200.00' }] }); await call(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId }); await approve('price-list', list.draftId);
  const buyer = await party('N buyer', ['customer', 'dealer']); await call(r, 'put', `/parties/${buyer}/credit`, { id: buyer, creditDays: 30, creditLimit: '900000.00', reason: 'E2E: terms' }); await call(o, 'put', `/sales/party-price-lists/${buyer}`, { partyId: buyer, priceListId: list.id, reason: 'E2E: price list' });
  // Sales: one order, three deliveries (two posted, one left a draft), one invoice posted and one left a draft.
  const order = await make('/sales/orders', { partyId: buyer, businessDate: today, notes: null, shipTo: null, lines: [{ itemId: item, qty: '9', rate: '200.00', discountPercent: '0' }] }); await call(r, 'post', `/sales/orders/${order}/confirm`, { id: order }); const orderLineId = (await get<{ lines: { id: string }[] }>(`/sales/orders/${order}`, { id: order })).lines[0]!.id;
  const deliver = async (post: boolean) => { const id = await make('/sales/deliveries', { orderId: order, locationId: place, businessDate: today, notes: null, lines: [{ orderLineId, qty: '3', batches: [{ batchId: batch, qty: '3' }], serials: [] }] }); if (post) await call(r, 'post', `/sales/deliveries/${id}/post`, { id }); return { id, line: (await get<{ lines: { id: string }[] }>(`/sales/deliveries/${id}`, { id })).lines[0]!.id }; };
  const bill = async (line: string, post: boolean) => { const id = await make('/sales/invoices', { partyId: buyer, businessDate: today, notes: null, lines: [{ deliveryLineId: line, qty: '3' }] }); if (post) await call(r, 'post', `/sales/invoices/${id}/post`, { id }); return id; };
  const d1 = await deliver(true), d2 = await deliver(true), d3 = await deliver(false), inv1 = await bill(d1.line, true), inv2 = await bill(d2.line, false);
  const credit = async (invoiceId: string) => { const l = (await get<{ lines: { id: string }[] }>(`/sales/invoices/${invoiceId}`, { id: invoiceId })).lines[0]!.id; return make('/sales/credit-notes', { invoiceId, kind: 'value', businessDate: today, locationId: null, reason: 'E2E: price agreed lower', refund: null, lines: [{ invoiceLineId: l, taxable: '10.00' }] }); };
  const cn1 = await credit(inv1); await call(r, 'post', `/sales/credit-notes/${cn1}/approval`, { id: cn1 }); await approve('credit-note', cn1);
  // Job work, and goods rejected and sent back to their supplier (one return posted, one a draft).
  const worker = await party('N worker', ['supplier']); await make('/stock/locations', { code: `NJ-${u}`, name: `N worker ${u}`, kind: 'job_work', partyId: worker });
  const sent = () => make('/stock/job-work/challans', { fromId: place, partyId: worker, businessDate: today, notes: null, lines: [{ itemId: item, qty: '2', batches: [{ batchId: batch, qty: '2' }], serials: [] }] }); const jw1 = await sent(), jw2 = await sent();
  const supplier = await party('N supplier', ['supplier']), po = await make('/purchasing/orders', { supplierId: supplier, businessDate: today, expectedBy: null, notes: null, lines: [{ itemId: item, qty: '10', rate: '100' }] });
  if ((await call<{ status: string }>(r, 'post', `/purchasing/orders/${po}/place`, { id: po })).status !== 'placed') await approve('purchase-order', po);
  const poLine = (await get<{ lines: { id: string }[] }>(`/purchasing/orders/${po}`, { id: po })).lines[0]!.id, grn = await make('/purchasing/receipts', { orderId: po, businessDate: today, locationId: place, rejectsLocationId: rejects, supplierRef: null, notes: null, lines: [{ orderLineId: poLine, received: '10' }] }), grnLine = (await get<{ lines: { id: string }[] }>(`/purchasing/receipts/${grn}`, { id: grn })).lines[0]!.id;
  await call(r, 'post', `/purchasing/receipts/${grn}/post`, { id: grn, lines: [{ lineId: grnLine, batches: [{ batchNo: null, accepted: '7', rejected: '3' }], serials: [], rejectReason: 'E2E: scratched' }] }); const grnBatch = (await get<{ lines: { batches: { batchId: string }[] }[] }>(`/purchasing/receipts/${grn}`, { id: grn })).lines[0]!.batches[0]!.batchId;
  const sendBack = async (post: boolean) => { const id = await make('/purchasing/returns', { supplierId: supplier, businessDate: today, locationId: rejects, reason: 'E2E: scratched', notes: null, lines: [{ receiptLineId: grnLine, qty: '1', batches: [{ batchId: grnBatch, qty: '1' }], serials: [] }] }); if (post) await call(r, 'post', `/purchasing/returns/${id}/post`, { id }); return id; }; const ret1 = await sendBack(true), ret2 = await sendBack(false);

  await as(page, baseURL!, 'admin'); const inv = (id: string) => [`/sales/invoices/${id}`, `/sales/invoices/${id}`] as const, dn = (id: string) => [`/sales/deliveries/${id}`, `/sales/deliveries/${id}`] as const;
  await rename(item, NEW);
  await shows(page, 'invoice posted before', [OLD], ...inv(inv1)); await shows(page, 'delivery posted before', [OLD], ...dn(d1.id)); await shows(page, 'credit note posted before', [OLD], `/sales/credit-notes/${cn1}`);
  await shows(page, 'job work challan sent before', [OLD], `/stock/job-work/${jw1}`, `/stock/job-work/challans/${jw1}`); await shows(page, 'supplier return posted before', [OLD], `/purchases/returns/${ret1}`, `/purchasing/returns/${ret1}`);
  await shows(page, 'draft invoice', [NEW], inv(inv2)[0]); await shows(page, 'draft delivery', [NEW], dn(d3.id)[0]); await shows(page, 'draft supplier return', [NEW], `/purchases/returns/${ret2}`);
  // The drafts post, and a credit note is made now for the old invoice: it says what that invoice says.
  await call(r, 'post', `/sales/invoices/${inv2}/post`, { id: inv2 }); await call(r, 'post', `/sales/deliveries/${d3.id}/post`, { id: d3.id }); await call(r, 'post', `/purchasing/returns/${ret2}/post`, { id: ret2 }); const jw3 = await sent();
  const cn2 = await credit(inv1); await shows(page, 'draft credit note on the old invoice (only noted)', null, `/sales/credit-notes/${cn2}`); await call(r, 'post', `/sales/credit-notes/${cn2}/approval`, { id: cn2 }); await approve('credit-note', cn2);
  await rename(item, TWO);
  await shows(page, 'after a second rename: old invoice', [OLD], ...inv(inv1)); await shows(page, 'after a second rename: old delivery', [OLD], ...dn(d1.id)); await shows(page, 'credit note made later for the old invoice', [OLD], `/sales/credit-notes/${cn2}`);
  await shows(page, 'invoice posted between', [NEW], ...inv(inv2)); await shows(page, 'delivery posted between', [NEW], ...dn(d3.id)); await shows(page, 'its delivery, posted before', [OLD], ...dn(d2.id)); await shows(page, 'supplier return posted between', [NEW], `/purchases/returns/${ret2}`, `/purchasing/returns/${ret2}`); await shows(page, 'challan sent between', [NEW], `/stock/job-work/${jw3}`, `/stock/job-work/challans/${jw3}`);
  // Cancelled after the renames: still the name it was issued with.
  await call(r, 'post', `/stock/job-work/challans/${jw2}/cancel`, { id: jw2, businessDate: today, reason: 'E2E: not sent' }); await call(r, 'post', `/purchasing/returns/${ret1}/cancel`, { id: ret1, businessDate: today, reason: 'E2E: not sent' }); await call(r, 'post', `/sales/invoices/${inv2}/cancel`, { id: inv2, businessDate: today, reason: 'E2E: in error' });
  await shows(page, 'cancelled challan', [OLD], `/stock/job-work/${jw2}`, `/stock/job-work/challans/${jw2}`); await shows(page, 'cancelled supplier return', [OLD], `/purchases/returns/${ret1}`, `/purchasing/returns/${ret1}`); await shows(page, 'cancelled invoice', [NEW], ...inv(inv2));
  // Not in the change: only noted.
  await shows(page, 'noted: the item', null, `/admin/items/${item}`); await shows(page, 'noted: the sales order', null, `/sales/orders/${order}`); await shows(page, 'noted: the purchase order', null, `/purchases/orders/${po}`); await shows(page, 'noted: the goods receipt', null, `/purchases/receipts/${grn}`);
  await page.goto('/sales/credit-notes'); await expect(page.locator('#main table').first()).toBeVisible();
});
