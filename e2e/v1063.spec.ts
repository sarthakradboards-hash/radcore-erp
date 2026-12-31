// Test round only, never merged (radcore-erp#1063): the invoice printout, read back from the PDF the server makes. Made-up data.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { formatDate } from '@radcore/lib-common';
import { expect, test } from './fixtures.ts';
import { as, call, enc, today } from './o3.ts';
import { apiSignIn, seedPerson } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

test.use({ actionTimeout: 15_000, storageState: { cookies: [], origins: [] } });
test.describe.configure({ timeout: 240_000 });
const u = randomUUID().slice(0, 6).toUpperCase();
const say = (what: string, v: unknown) => console.log(`O1063 ${what} => ${JSON.stringify(v)}`);
let r: APIRequestContext, o: APIRequestContext, placeId = '', buyer = '', categoryId = '';
type It = { id: string; batchId: string; name: string; rate: string; serials: string[]; used: number };
const SCOOTER = `P scooter ${u}`, HELMET = `P helmet ${u}`, CHARGER = `P charger ${u}`, LONG = `P replacement battery pack with charger lead and mounting bracket for the city model ${u}`;
const it: Record<string, It> = {};
const serial = (k: string, i: number) => `${k}${u}${String(i).padStart(4, '0')}`; // 11 or 12 letters and figures
const chassis = (i: number) => `MA9RBX${u}${String(i).padStart(5, '0')}`; // 17, as a real one

test.beforeAll(async ({ baseURL }) => {
  test.setTimeout(240_000);
  r = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `P setup ${u}` })).email); o = await apiSignIn(baseURL!, (await seedPerson('owner', { name: `P owner ${u}` })).email);
  await openYearFor(today);
  for (const [hsn, rate] of [['9503', '5'], ['85044030', '18']]) await call(r, 'put', '/gst/rates', { hsn, effectiveFrom: '2020-01-01', rate, source: 'E2E notification', note: null, reason: 'E2E: GST rate' });
  categoryId = (await call<{ id: string }>(r, 'post', '/item-categories', { name: `P goods ${u}` })).id;
  placeId = (await call<{ id: string }>(r, 'post', '/stock/locations', { code: `P-${u}`, name: `P store ${u}`, kind: 'store' })).id;
  const list = await call<{ id: string; draftId: string }>(r, 'post', '/price-lists', { name: `P list ${u}`, taxInclusive: false });
  for (const [key, name, hsn, rate, serialised, hasChassis] of [['scooter', SCOOTER, '9503', '80000.00', true, true], ['helmet', HELMET, '85044030', '1234.56', false, false], ['charger', CHARGER, '85044030', '999.99', true, false], ['long', LONG, '9503', '250.00', false, false]] as const) {
    const { id } = await call<{ id: string }>(r, 'post', '/items', { sku: `P${key}-${u}`, name, categoryId, hsn, unit: 'NOS', barcode: null, serialised, hasChassis, purchasePrice: '1' });
    const n = key === 'scooter' ? 200 : key === 'charger' ? 10 : 2000, serials = serialised ? Array.from({ length: n }, (_, i) => serial(key === 'scooter' ? 'SCT' : 'CHG', i + 1)) : [];
    const got = await receiveStock([{ itemId: id, qty: String(n), rate: '1', ...(serialised ? { units: serials.map((serialNo, i) => ({ serialNo, ...(hasChassis ? { chassisNo: chassis(i + 1) } : {}) }) as { serialNo: string; chassisNo: string }) } : {}) }], placeId, today);
    it[key] = { id, batchId: got[id]!, name, rate, serials, used: 0 };
  }
  await call(r, 'put', `/price-lists/versions/${list.draftId}/rates`, { id: list.draftId, rates: Object.values(it).map((i) => ({ itemId: i.id, rate: i.rate })) });
  await call(r, 'post', `/price-lists/versions/${list.draftId}/approval`, { id: list.draftId });
  const id = (await call<{ items: { id: string; recordId: string }[] }>(o, 'get', `/approvals/price-list?input=${enc({ filter: {}, limit: 100 })}`)).items.find((p) => p.recordId === list.draftId)!.id;
  const { versionHash } = await call<{ versionHash: string }>(o, 'get', `/approvals/price-list/${id}?input=${enc({ id })}`); await call(o, 'post', `/approvals/price-list/${id}/decision`, { id, decision: 'approve', versionHash });
  await call(o, 'put', '/sales/discount-limits', { role: 'admin', maxPercent: '20', reason: 'E2E: limit' });
  buyer = (await call<{ id: string }>(r, 'post', '/parties', { name: `P buyer ${u}`, kinds: ['customer', 'dealer'], gstin: null, pan: null, composition: false, stateCode: '29', phone: null, email: null, addressLine1: `${u} Brigade Road`, addressLine2: null, city: 'Bengaluru', pincode: '560001' })).id;
  await call(r, 'put', `/parties/${buyer}/credit`, { id: buyer, creditDays: 30, creditLimit: '900000000.00', reason: 'E2E: terms' }); await call(o, 'put', `/sales/party-price-lists/${buyer}`, { partyId: buyer, priceListId: list.id, reason: 'E2E: price list' });
});
test.afterAll(async () => { await o.put('/api/sales/discount-limits', { data: { role: 'admin', maxPercent: null, reason: 'E2E: back' }, headers: { 'idempotency-key': randomUUID() } }); await r.dispose(); await o.dispose(); });

type L = [item: string, qty: number, discount: string];
/** Ordered, delivered (`back`: that many of the first line's units returned before billing) and billed: a posted invoice, and each line's serials. */
async function invoice(lines: L[], back = 0, shipTo: unknown = null) {
  const order = await call<{ id: string }>(r, 'post', '/sales/orders', { partyId: buyer, businessDate: today, notes: null, shipTo, lines: lines.map(([k, qty, discountPercent]) => ({ itemId: it[k]!.id, qty: String(qty), rate: it[k]!.rate, discountPercent })) });
  await call(r, 'post', `/sales/orders/${order.id}/confirm`, { id: order.id }); const so = await call<{ lines: { id: string }[] }>(r, 'get', `/sales/orders/${order.id}?input=${enc({ id: order.id })}`);
  const took = lines.map(([k, qty]) => { const i = it[k]!; if (i.serials.length === 0) return []; i.used += qty; return i.serials.slice(i.used - qty, i.used); });
  const dn = await call<{ id: string }>(r, 'post', '/sales/deliveries', { orderId: order.id, locationId: placeId, businessDate: today, notes: null, lines: lines.map(([k, qty], n) => ({ orderLineId: so.lines[n]!.id, qty: String(qty), batches: [{ batchId: it[k]!.batchId, qty: String(qty) }], serials: took[n] })) });
  await call(r, 'post', `/sales/deliveries/${dn.id}/post`, { id: dn.id }); const done = await call<{ lines: { id: string }[] }>(r, 'get', `/sales/deliveries/${dn.id}?input=${enc({ id: dn.id })}`);
  let returned: string[] = [];
  if (back > 0) { returned = took[0]!.slice(0, back); const ret = await call<{ id: string }>(r, 'post', '/sales/delivery-returns', { deliveryId: dn.id, locationId: placeId, businessDate: today, notes: null, lines: [{ deliveryLineId: done.lines[0]!.id, qty: String(back), batches: [{ batchId: it[lines[0]![0]]!.batchId, qty: String(back) }], serials: returned }] }); await call(r, 'post', `/sales/delivery-returns/${ret.id}/post`, { id: ret.id }); }
  const draft = await call<{ id: string }>(r, 'post', '/sales/invoices', { partyId: buyer, businessDate: today, notes: null, lines: lines.map(([, qty], n) => ({ deliveryLineId: done.lines[n]!.id, qty: String(n === 0 ? qty - back : qty) })) });
  const { number, total } = await call<{ number: string; total: string }>(r, 'post', `/sales/invoices/${draft.id}/post`, { id: draft.id });
  return { id: draft.id, number, total, took, returned, delivery: dn.id, line: done.lines[0]!.id };
}

type W = { p: number; x: number; y: number; w: number; s: string };
/** Every piece of text on the PDF with its place, y counted from the top. */
async function read(pdf: Buffer) {
  const lib = '/tmp/pdfread/node_modules/pdfjs-dist/legacy/build/pdf.mjs'; const js = (await import(lib)) as { getDocument: (x: unknown) => { promise: Promise<{ numPages: number; getPage: (n: number) => Promise<{ view: number[]; getTextContent: () => Promise<{ items: { str: string; width: number; transform: number[] }[] }> }> }> } };
  const doc = await js.getDocument({ data: new Uint8Array(pdf), verbosity: 0 }).promise, words: W[] = [], size: number[][] = [];
  for (let p = 1; p <= doc.numPages; p++) { const page = await doc.getPage(p); size.push(page.view.slice(2)); for (const i of (await page.getTextContent()).items) if (i.str.trim() !== '') words.push({ p, x: i.transform[4]!, y: page.view[3]! - i.transform[5]!, w: i.width, s: i.str }); }
  const lines: { p: number; y: number; words: W[]; t: string }[] = [];
  for (const w of [...words].sort((a, b) => a.p - b.p || a.y - b.y || a.x - b.x)) { const l = lines.at(-1); if (l !== undefined && l.p === w.p && Math.abs(l.y - w.y) < 2) l.words.push(w); else lines.push({ p: w.p, y: w.y, words: [w], t: '' }); }
  for (const l of lines) { l.words.sort((a, b) => a.x - b.x); l.t = l.words.map((w) => w.s).join('').replace(/\s+/g, ''); }
  // Off the sheet or into its margin, and words printed over each other.
  const bad: string[] = []; const m = size[0]![0]! > 300 ? 34 : 9;
  for (const w of words) { const [W0, H0] = size[w.p - 1]!; if (w.x < m || w.x + w.w > W0! - m + 1 || w.y < m || w.y > H0! - 10) bad.push(`p${w.p} off the sheet: ${w.s} ${Math.round(w.x)},${Math.round(w.y)}`); }
  for (const l of lines) for (let i = 1; i < l.words.length; i++) { const a = l.words[i - 1]!, b = l.words[i]!; if (a.x + a.w > b.x + 1) bad.push(`p${l.p} overlap: ${a.s} | ${b.s} ${Math.round(l.y)}`); }
  for (let i = 1; i < lines.length; i++) { const a = lines[i - 1]!, b = lines[i]!; if (a.p === b.p && b.y - a.y < 6 && a.words.some((x) => b.words.some((y) => x.x < y.x + y.w - 1 && y.x < x.x + x.w - 1))) bad.push(`p${a.p} lines touch: ${a.t} | ${b.t}`); }
  return { pages: doc.numPages, size, words, lines, bad: [...new Set(bad)] };
}
const n = (s: string) => Math.round(Number(s.replace(/,/g, '')) * 100);
const rs = (t: string) => [...t.matchAll(/([-−]?)₹([-−]?)([\d,]+\.\d\d)/g)].map((m) => (m[1] !== '' || m[2] !== '' ? -1 : 1) * n(m[3]!));
const get = async (id: string, paper: 'a4' | 'thermal80') => { const t0 = Date.now(), res = await r.get(`/api/sales/invoices/${id}/pdf?input=${enc({ paper })}`), body = await res.body(); expect(res.status(), body.subarray(0, 300).toString()).toBe(200); say(`${paper} made in`, `${Date.now() - t0} ms, ${body.length} bytes`); return read(body); };
type Read = Awaited<ReturnType<typeof read>>;
/** The table's words with no spaces, page footers left out: read down the Item column, and read straight across. */
const table = (d: Read) => { const head = d.lines.find((l) => l.t.includes('Item') && l.t.includes('HSN'))!, x0 = head.words.find((w) => w.s.trim() === 'Item')!.x, x1 = head.words.find((w) => w.s.trim() === 'HSN')!.x, body = d.lines.filter((l) => (l.p > head.p || l.y > head.y) && !/Page\d+of\d+$/.test(l.t)); const flat = (x: string[]) => x.join('').replace(/\s+/g, ''); return { column: flat(body.flatMap((l) => l.words.filter((w) => w.x >= x0 - 1 && w.x < x1 - 1).map((w) => w.s))), across: flat(body.map((l) => l.t)) }; };
const missing = (d: Read, all: string[]) => { const x = table(d); return all.filter((s) => !x.column.includes(s) && !x.across.includes(s)); };
const twice = (d: Read, all: string[]) => { const { across } = table(d); return all.filter((s) => across.split(s).length > 2); };
const row = (d: Read, k: number) => d.lines.filter((l) => l.t.startsWith(String(k)) && rs(l.t).length >= 3 && Math.abs(l.words[0]!.x - 36) < 3 && l.words[0]!.s.trim() === String(k));
const total = (d: Read, label: string) => { const l = d.lines.filter((x) => x.t.replace(/\s/g, '').startsWith(label) && rs(x.t).length === 1).at(-1); return l === undefined ? null : rs(l.t)[0]!; };
/** The printed lines add up to the printed totals, and those to the invoice's. */
const adds = (d: Read, count: number, stored: string) => { let taxable = 0, amount = 0; for (let k = 1; k <= count; k++) { const l = row(d, k); expect(l.length, `line ${k} is printed once`).toBe(1); const m = rs(l[0]!.t); taxable += m.at(-2)!; amount += m.at(-1)!; } const T = { taxable: total(d, 'Taxablevalue')!, igst: total(d, 'IGST') ?? 0, off: total(d, 'Roundoff') ?? 0, total: total(d, 'Total')! }; say('adds up', { linesTaxable: taxable, linesAmount: amount, ...T, stored }); expect(taxable).toBe(T.taxable); expect(amount).toBe(T.taxable + T.igst); expect(T.taxable + T.igst + T.off).toBe(T.total); expect(T.total).toBe(n(stored)); expect(total(d, 'CGST'), 'another state: IGST only').toBeNull(); };

test('1063-1 a discounted line, serials and a buyer in another state, printed from the invoice’s page and on the roll', async ({ page, baseURL }) => {
  const inv = await invoice([['scooter', 4, '10'], ['helmet', 3, '0'], ['charger', 2, '2.5']]); expect(inv.total).toBe('309071.00');
  await as(page, baseURL!, 'admin'); await page.goto(`/sales/invoices/${inv.id}`); const names = await page.getByRole('button', { name: /print/i }).allInnerTexts(); say('print buttons', names);
  const got = page.waitForResponse((x) => /\/sales\/invoices\/[^/]+\/pdf/.test(x.url())); await page.getByRole('button', { name: /print.*A4|A4/i }).first().click(); const res = await got; expect(res.status()).toBe(200); say('from the page', res.headers()['content-type']);
  const d = await get(inv.id, 'a4'); say('the A4 page', d.lines.map((l) => l.words.map((w) => w.s.trim()).join(' '))); expect(d.bad).toEqual([]); expect(d.pages).toBe(1);
  const all = d.lines.map((l) => l.t).join('\n'); for (const x of ['Maharashtra(27)', 'Karnataka(29)', 'Placeofsupply', inv.number, formatDate(today), `${u}BrigadeRoad,Bengaluru560001`, 'Disc.']) expect(all, x).toContain(x.replace(/\s/g, ''));
  expect(d.lines.find((l) => l.t.startsWith('Placeofsupply'))!.t).toBe('PlaceofsupplyKarnataka(29)'); expect(all).not.toContain('Statecode');
  // 80,000.00 × 4 less 10%; 1,234.56 × 3; 999.99 × 2 less 2.5%
  for (const [k, want] of [[1, ['₹80,000.00', '10%', '₹2,88,000.00', '5%', '₹3,02,400.00']], [2, ['₹1,234.56', '0%', '₹3,703.68', '18%', '₹4,370.34']], [3, ['₹999.99', '2.5%', '₹1,949.98', '18%', '₹2,300.98']]] as const) expect(row(d, k)[0]!.t, `line ${k}`).toContain(want.join(''));
  adds(d, 3, inv.total); expect([total(d, 'Taxablevalue'), total(d, 'IGST'), total(d, 'Roundoff')]).toEqual([29365366, 1541766, -32]);
  const units = inv.took.flat(), withChassis = inv.took[0]!.map((s) => chassis(it['scooter']!.serials.indexOf(s) + 1)); expect(missing(d, [...units, ...withChassis])).toEqual([]); expect(twice(d, units)).toEqual([]); expect(table(d).across).toMatch(/Serial/);
  const roll = await get(inv.id, 'thermal80'); say('the roll', [roll.pages, roll.size, roll.lines.map((l) => l.words.map((w) => w.s.trim()).join(' '))]); expect(roll.pages).toBe(1); expect(roll.bad).toEqual([]); expect(missing(roll, [...units, ...withChassis])).toEqual([]); expect(roll.lines.map((l) => l.t).join('\n')).toContain('Karnataka(29)'); say('the roll names a discount', roll.lines.some((l) => /disc/i.test(l.t)));
});
test('1063-2 no discount: no column for one; units returned before billing are left off; a ship-to in a third state', async () => {
  const inv = await invoice([['scooter', 3, '0'], ['helmet', 1, '0']], 1, { name: `P site ${u}`, address: '9 Mount Road, Chennai 600002', stateCode: '33' }), d = await get(inv.id, 'a4'); expect(d.bad).toEqual([]); const all = d.lines.map((l) => l.t).join('\n'); expect(all).not.toContain('Disc.'); expect(all).toContain('TamilNadu(33)');
  expect(missing(d, inv.took[0]!), 'the one returned, and only it').toEqual(inv.returned); adds(d, 2, inv.total);
});
test('1063-3 45 lines run onto a second page and more', async () => {
  const kinds: L[] = Array.from({ length: 45 }, (_, i) => (i % 9 === 4 ? ['scooter', 2, '5'] : i % 3 === 0 ? ['long', i + 1, '0'] : ['helmet', i + 1, i % 2 === 0 ? '12.5' : '0'])), inv = await invoice(kinds), d = await get(inv.id, 'a4');
  say('pages', [d.pages, d.lines.filter((l) => /Page\d+of\d+/.test(l.t)).map((l) => l.t), 'the head on each page', d.lines.filter((l) => l.t.includes('HSN') && l.t.includes('Taxable')).map((l) => l.p)]); say('around the breaks', d.lines.filter((l, i) => d.lines[i + 1]?.p !== l.p || d.lines[i - 1]?.p !== l.p || d.lines[i + 2]?.p !== l.p).map((l) => `p${l.p} ${Math.round(l.y)} ${l.t.slice(0, 90)}`));
  expect(d.pages).toBeGreaterThan(1); expect(d.bad).toEqual([]); adds(d, 45, inv.total); expect(missing(d, inv.took.flat())).toEqual([]); say('its last lines', d.lines.slice(-9).map((l) => `p${l.p} ${l.t}`));
});
for (const count of [24, 26, 80]) test(`1063-4 one line of ${count} scooters: every serial is on the paper, A4 and roll`, async () => {
  const inv = await invoice([['scooter', count, '10'], ['helmet', 2, '0']]), units = inv.took[0]!, all = [...units, ...units.map((s) => chassis(it['scooter']!.serials.indexOf(s) + 1))];
  for (const paper of ['a4', 'thermal80'] as const) { const d = await get(inv.id, paper), gone = missing(d, all); say(`${count} on one line, ${paper}`, { pages: d.pages, size: d.size[0], missing: gone.length, first: gone[0], bad: d.bad.slice(0, 6), breaks: d.lines.filter((l, i) => d.lines[i + 1]?.p !== l.p || d.lines[i - 1]?.p !== l.p).map((l) => `p${l.p} ${Math.round(l.y)} ${l.t.slice(0, 80)}`) }); expect.soft(gone, `${paper}: not on the paper`).toEqual([]); expect.soft(twice(d, units), `${paper}: printed twice`).toEqual([]); expect.soft(d.bad.slice(0, 10), `${paper}: off the sheet or over each other`).toEqual([]); if (paper === 'a4') adds(d, 2, inv.total); }
});
test('1063-5 cancelled, then the goods come back: a reprint still lists what it billed', async () => {
  const inv = await invoice([['scooter', 3, '10'], ['helmet', 1, '0']]), units = inv.took[0]!; const before = await get(inv.id, 'a4'); expect(missing(before, units)).toEqual([]);
  await call(r, 'post', `/sales/invoices/${inv.id}/cancel`, { id: inv.id, businessDate: today, reason: 'E2E: raised in error' }); const cancelled = await get(inv.id, 'a4'); expect(missing(cancelled, units), 'cancelled, the goods still out').toEqual([]); expect(cancelled.lines[0]!.t).toBe('Taxinvoice(cancelled)');
  const giveBack = async (some: string[]) => { const ret = await call<{ id: string }>(r, 'post', '/sales/delivery-returns', { deliveryId: inv.delivery, locationId: placeId, businessDate: today, notes: null, lines: [{ deliveryLineId: inv.line, qty: String(some.length), batches: [{ batchId: it['scooter']!.batchId, qty: String(some.length) }], serials: some }] }); await call(r, 'post', `/sales/delivery-returns/${ret.id}/post`, { id: ret.id }); };
  await giveBack(units.slice(0, 1)); expect.soft(missing(await get(inv.id, 'a4'), units), 'one of them back').toEqual([]); await giveBack(units.slice(1)); for (const paper of ['a4', 'thermal80'] as const) { const d = await get(inv.id, paper); expect.soft(missing(d, units), `all of them back, ${paper}`).toEqual([]); expect.soft(d.bad).toEqual([]); }
});
