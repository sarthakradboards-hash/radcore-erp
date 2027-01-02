// RAD-120 (RC-152; ADR-007 §7, Rule 46) on a real PostgreSQL, over real HTTP: the sales printouts. A posted
// delivery's challan comes back as a PDF on the 80 mm roll, no-store, with one access row; a draft invoice is refused
// wrong_status; the key and the record scope hold; a draft quote prints. The invoice's template is checked in a
// transaction that's rolled back, since its company profile must stay unset for company.test.ts.
import { randomUUID } from 'node:crypto';
import { recordPayment, setCompanyProfile, systemAccountId } from '@radcore/lib-accounts';
import { moneyString, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { AppError, createPrintPool, createSecrets, loadConfig, type Ctx, type PrintBlock, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { addInvoice, getInvoiceById, addQuote, cancelEInvoiceNow, cancelInvoiceNow, challanPrint, invoicePrint, postInvoiceNow, quotePrint, receiptPrint, recordEInvoiceNow, addDeliveryReturn, getDeliveryById, postDeliveryReturnNow } from '@radcore/lib-sales';
import { recordEInvoice } from '@radcore/lib-sales/contract';
import { addPlace } from '@radcore/lib-stock';
import { testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, listen } from '../apps/api/src/app.ts';
import printRoutes from '../apps/api/src/routes/print.ts';
import { postedDelivery } from './delivered-fixture.ts';
import { owners } from './owner-fixture.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
// A fixed past day, so no test reads the run date (RC-156).
const DATE = '2026-11-15';
const KEYS = ['sales:read', 'sales:write', 'deliveries:write', 'invoices:write', 'parties:write', 'parties:manage', 'items:write',
  'locations:write', 'gst:write', 'company:write', 'cost:read', 'payments:write'];
const staff: Principal = { kind: 'user', userId: randomUUID(), permissions: KEYS };
const q = (s: string) => quantityString().parse(s);
const COMPANY = { legalName: 'Radboards Pvt Ltd', gstin: '27AAPFU0939F1ZV', addressLine1: 'Plot 4, Bhosari MIDC', addressLine2: null,
  city: 'Pune', pincode: '411019', reason: 'Printouts in a test' };
class RolledBack extends Error {}
const config = () => loadConfig(testSettings(), 'api');

describe.skipIf(!url || !superUrl)('sales printouts', () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  beforeAll(() => owners(su, staff));
  const db = createDatabase(pool);
  const printing = createPrintPool({ size: 1 });
  afterAll(async () => {
    await printing.close();
    await pool.end();
    await su.end();
  });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal = staff) => runInTransaction(db, WRITE, as, randomUUID(), fn);

  /** GET `path`'s printout on `paper` as `who`: its status, headers and bytes. */
  async function print(who: Principal, path: string, paper: 'a4' | 'thermal80') {
    const app = createApp(config(), { info: () => undefined, error: () => undefined },
      { db, authenticate: async () => who, routes: printRoutes, secrets: createSecrets(config().secrets) });
    const server = await listen(app, 0, '127.0.0.1');
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}${path}?input=${encodeURIComponent(JSON.stringify({ paper }))}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      return { status: res.status, type: res.headers.get('content-type'), store: res.headers.get('cache-control'), bytes,
        code: res.headers.get('content-type')?.startsWith('application/json') === true ? (JSON.parse(bytes.toString()) as { code: string }).code : null };
    } finally {
      await server.stop();
    }
  }
  const accessRows = async (table: string, id: string) =>
    (await su.query('select created_by from radcore.access_log where record_table = $1 and record_id = $2', [table, id])).rows;

  it("answers a posted delivery's challan on the 80 mm roll as a PDF, no-store, and logs one look at it", async () => {
    const at = await postedDelivery(run, su, DATE);
    const res = await print(staff, `/sales/deliveries/${at.deliveryId}/pdf`, 'thermal80');
    expect([res.status, res.type, res.store, res.bytes.subarray(0, 5).toString()]).toEqual([200, 'application/pdf', 'no-store', '%PDF-']);
    const width = /\/MediaBox \[0 0 ([\d.]+)/.exec(res.bytes.toString('latin1'))?.[1];
    expect(Math.round(Number(width))).toBe(227);
    expect(await accessRows('deliveries', at.deliveryId)).toEqual([{ created_by: `user:${staff.userId}` }]);
    // A challan is statutory (Rule 55): the consignee's address prints in full, and the party's look is logged too.
    const m = await run((ctx) => challanPrint.read(ctx, at.deliveryId));
    expect([m.party.addressLine1, m.party.city]).toEqual(['12 MG Road', 'Pune']);
    expect(await accessRows('parties', at.partyId)).toEqual([{ created_by: `user:${staff.userId}` }]);
  }, 60_000);

  it('refuses a draft invoice (wrong_status), and holds the key and the record scope', async () => {
    const at = await postedDelivery(run, su, DATE);
    const { id } = await run((ctx) => addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null,
      lines: [{ deliveryLineId: at.deliveryLineId, qty: q('1') }] }));
    const draft = await print(staff, `/sales/invoices/${id}/pdf`, 'a4');
    const keyless = await print({ kind: 'user', userId: randomUUID(), permissions: ['sales:write'] }, `/sales/deliveries/${at.deliveryId}/pdf`, 'a4');
    const own = await print({ kind: 'user', userId: randomUUID(), permissions: ['sales:read'], ownScope: ['sales:read'] },
      `/sales/deliveries/${at.deliveryId}/pdf`, 'a4');
    expect([[draft.status, draft.code], [keyless.status, keyless.code], [own.status, own.code]])
      .toEqual([[422, 'wrong_status'], [403, 'forbidden'], [404, 'not_found']]);
    // Nothing refused was logged as a look.
    expect(await accessRows('deliveries', at.deliveryId)).toEqual([]);
  }, 60_000);

  it('prints a draft quote on A4', async () => {
    const at = await postedDelivery(run, su, DATE);
    const { id } = await run((ctx) => addQuote(ctx, { partyId: at.partyId, businessDate: DATE, validUntil: null, notes: null,
      lines: [{ itemId: at.itemId, qty: q('2'), rate: unitPriceString().parse('80000'), discountPercent: percentString({ max: '100' }).parse('0') }] }));
    const res = await print(staff, `/sales/quotes/${id}/pdf`, 'a4');
    expect([res.status, res.type, res.bytes.subarray(0, 5).toString()]).toEqual([200, 'application/pdf', '%PDF-']);
    // A quote isn't statutory: the party's address shows as on the screen, so without parties:contact it's hidden and no
    // look at the party is logged; with the key it shows, and the look is (the architect on RAD-120).
    const hidden = await run((ctx) => quotePrint.read(ctx, id));
    expect([hidden.party.addressLine1, hidden.party.city, await accessRows('parties', at.partyId)]).toEqual(['Hidden', null, []]);
    const contact: Principal = { ...staff, userId: randomUUID(), permissions: [...KEYS, 'parties:contact'] };
    expect((await print(contact, `/sales/quotes/${id}/pdf`, 'a4')).status).toBe(200);
    expect((await run((ctx) => quotePrint.read(ctx, id), contact)).party.addressLine1).toBe('12 MG Road');
    expect(await accessRows('parties', at.partyId)).toEqual([{ created_by: `user:${contact.userId}` }]);
  }, 60_000);

  // The architect's ruling: one posted receipt under receipts:print, with no balance on it; a draft and a payment out
  // are not_found; without the key, forbidden.
  it('prints a posted receipt under receipts:print alone, with no balance; a draft or a payment out is not_found', async () => {
    const at = await postedDelivery(run, su, DATE);
    const pay = (kind: 'receipt' | 'payment', amount: string) => run(async (ctx) => recordPayment(ctx, { kind, partyId: at.partyId,
      businessDate: DATE, amount: moneyString().parse(amount), accountId: await systemAccountId(ctx, 'cash'),
      // Each its own reference: a second receipt with the same one is asked about first (RAD-278, D-084).
      reference: amount === '500.00' ? 'UTR 4431' : `UTR ${amount}` }));
    const posted = await pay('receipt', '500.00');
    // Past the day's cash limit, so it waits as a draft for an owner (s.269ST).
    const draft = await pay('receipt', '250000.00');
    const out = await pay('payment', '100.00');
    expect([posted.status, draft.status, out.status]).toEqual(['posted', 'pending_approval', 'posted']);
    const counter: Principal = { kind: 'user', userId: randomUUID(), permissions: ['receipts:print'] };
    const res = await print(counter, `/sales/receipts/${posted.id}/pdf`, 'thermal80');
    expect([res.status, res.type, res.bytes.subarray(0, 5).toString()]).toEqual([200, 'application/pdf', '%PDF-']);
    expect(await accessRows('payments', posted.id)).toEqual([{ created_by: `user:${counter.userId}` }]);
    const m = await run((ctx) => receiptPrint.read(ctx, posted.id));
    expect(Object.keys(m).sort()).toEqual(['account', 'amount', 'appliedTo', 'businessDate', 'company', 'number', 'partyName', 'reference', 'tds']);
    expect([m.amount, m.reference, m.account]).toEqual(['500.00', 'UTR 4431', 'Cash']);
    const codes = [(await print(counter, `/sales/receipts/${draft.id}/pdf`, 'a4')).code, (await print(counter, `/sales/receipts/${out.id}/pdf`, 'a4')).code,
      (await print({ ...counter, permissions: ['sales:read'] }, `/sales/receipts/${posted.id}/pdf`, 'a4')).code];
    expect(codes).toEqual(['not_found', 'not_found', 'forbidden']);
  }, 60_000);

  it('lays out every Rule 46 particular on the invoice, as issued, and renders it on both papers', async () => {
    const at = await postedDelivery(run, su, DATE);
    let blocks: { a4: readonly PrintBlock[]; roll: readonly PrintBlock[]; number: string } | undefined;
    await run(async (ctx) => {
      await setCompanyProfile(ctx, COMPANY);
      const { id } = await addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null,
        lines: [{ deliveryLineId: at.deliveryLineId, qty: q('1') }] });
      const { number } = await postInvoiceNow(ctx, { id });
      const m = await invoicePrint.read(ctx, id);
      // Its frozen buyer's address is on every copy (Rule 46), so every print is a look at the party too.
      expect(invoicePrint.looks?.(m)).toEqual([{ table: 'parties', id: at.partyId }]);
      blocks = { a4: invoicePrint.layout(m, 'a4'), roll: invoicePrint.layout(m, 'thermal80'), number };
      throw new RolledBack();
    }).catch((e: unknown) => {
      if (!(e instanceof RolledBack)) throw e;
    });
    if (blocks === undefined) throw new Error('the invoice was not laid out');
    const words = JSON.stringify(blocks.a4);
    for (const particular of ['Tax invoice', 'Radboards Pvt Ltd', '27AAPFU0939F1ZV', blocks.number, '15-11-2026', 'Place of supply',
      'Bill to', '12 MG Road, Pune 411001', 'Unregistered', 'Scooter', 'HSN', '₹84,000.00', 'Eighty Four Thousand Rupees Only',
      'Tax payable on reverse charge: No', 'Authorised signatory']) expect(words, particular).toContain(particular);
    for (const [paper, b] of [['a4', blocks.a4], ['thermal80', blocks.roll]] as const) {
      expect(Buffer.from(await printing.render(b, paper, blocks.number)).subarray(0, 5).toString()).toBe('%PDF-');
    }
  }, 60_000);

  // RAD-278: the invoice names the state (D-025), shows a discount (D-107) and the units it bills (D-015).
  it('prints the state by name, a line’s discount, and the units a whole line bills, none on a part', async () => {
    const at = await postedDelivery(run, su, DATE, 'new', { units: 2, chassis: true });
    const billing = async (qty: string) => {
      let out = { words: '', discounted: '', screen: '', pages: [] as number[] };
      await run(async (ctx) => {
        await setCompanyProfile(ctx, COMPANY);
        const { id } = await addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null,
          lines: [{ deliveryLineId: at.deliveryLineId, qty: q(qty) }] });
        await postInvoiceNow(ctx, { id });
        const m = await invoicePrint.read(ctx, id);
        const words = (x: typeof m) => JSON.stringify(invoicePrint.layout(x, 'a4'));
        // A long list of units flows on to a second A4 page, and the roll stays one long page.
        const many = { ...m, units: new Map([[1, Array.from({ length: 80 }, (_, n) => `Serial SN-LONG-${String(n)}, chassis CH-LONG-${String(n)}`).join('\n')]]) };
        const pages = [];
        for (const paper of ['a4', 'thermal80'] as const) {
          const pdf = await printing.render(invoicePrint.layout(many, paper), paper, 'x');
          pages.push(Buffer.from(pdf).toString('latin1').match(/\/Type\s*\/Page\b(?!s)/g)?.length ?? 0);
        }
        const screen = (await getInvoiceById(ctx, { id })).lines[0]?.serialText ?? '';
        out = { pages, screen, words: words(m), discounted: words({ ...m, lines: m.lines.map((l) => ({ ...l, discountPercent: '10.00' })) }) };
        throw new RolledBack();
      }).catch((e: unknown) => {
        if (!(e instanceof RolledBack)) throw e;
      });
      return out;
    };
    const whole = await billing('2');
    expect(whole.words).toContain('["Place of supply","Maharashtra (27)"]');
    // The invoice's page reads the same text as its print.
    for (const s of at.serials) for (const said of [whole.words, whole.screen]) expect(said).toContain(`Serial ${s}, chassis CH${s}`);
    expect([whole.words.includes('Disc.'), whole.discounted.includes('"Disc."'), whole.discounted.includes('"10%"')]).toEqual([false, true, true]);
    expect([(whole.pages[0] ?? 0) > 1, whole.pages[1]]).toEqual([true, 1]);
    const part = await billing('1');
    expect(part.words).not.toContain('Serial SN-');
    expect(part.screen).toBe('');

    // Cancelled, then the goods back: the reprint still names what it billed.
    const cancels: Principal = { ...staff, userId: randomUUID(), permissions: [...KEYS, 'invoices:cancel'] };
    const { id } = await run(async (ctx) => {
      await setCompanyProfile(ctx, COMPANY);
      const made = await addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, lines: [{ deliveryLineId: at.deliveryLineId, qty: q('2') }] });
      await postInvoiceNow(ctx, { id: made.id });
      return made;
    });
    await run((ctx) => cancelInvoiceNow(ctx, { id, businessDate: DATE, reason: 'Billed in error' }), cancels);
    await run(async (ctx) => {
      const [line] = (await getDeliveryById(ctx, { id: at.deliveryId })).lines;
      // A serialised unit comes back only into a rejects place (D-036).
      const { id: rejectsId } = await addPlace(ctx, { code: `R${randomUUID().slice(0, 8).toUpperCase()}`, name: `Rejects ${randomUUID()}`, kind: 'rejected' });
      const back = await addDeliveryReturn(ctx, { deliveryId: at.deliveryId, locationId: rejectsId, businessDate: DATE, reason: 'Came back', notes: null,
        lines: [{ deliveryLineId: at.deliveryLineId, qty: q('2'), batches: line!.batches.map((b) => ({ batchId: b.batchId, qty: q(b.qty) })), serials: at.serials,
          conditions: at.serials.map((serialNo) => ({ serialNo, condition: 'used' as const })) }] });
      await postDeliveryReturnNow(ctx, { id: back.id });
    });
    const reprint = JSON.stringify(invoicePrint.layout(await run((ctx) => invoicePrint.read(ctx, id)), 'a4'));
    for (const s of at.serials) expect(reprint).toContain(`Serial ${s}`);
  }, 60_000);

  // RAD-161 (ADR-010 §12, RC-116, Rule 48(4)): the e-invoice, entered once, prints its IRN and acknowledgement, and its
  // signed QR as a QR code drawn in the print thread while the IRN is live; a live IRN blocks cancelling the invoice.
  it('prints an e-invoice’s IRN and its QR while live, refuses a second entry, and cancels the invoice only once the IRN is', async () => {
    const at = await postedDelivery(run, su, DATE);
    const canceller: Principal = { ...staff, permissions: [...KEYS, 'invoices:cancel'] } as Principal;
    const IRN = 'A1B2C3D4E5F60718293A4B5C6D7E8F90A1B2C3D4E5F60718293A4B5C6D7E8F90';
    const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));
    let seen: { before: readonly PrintBlock[]; live: readonly PrintBlock[]; gone: readonly PrintBlock[]; codes: string[] } | undefined;
    await run(async (ctx) => {
      await setCompanyProfile(ctx, COMPANY);
      const { id } = await addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null,
        lines: [{ deliveryLineId: at.deliveryLineId, qty: q('1') }] });
      await postInvoiceNow(ctx, { id });
      const before = invoicePrint.layout(await invoicePrint.read(ctx, id), 'a4');
      const entry = recordEInvoice.input.parse({ id, irn: IRN, ackNumber: '112410012345678', ackDate: DATE, qr: 'eyJhbGciOiJSUzI1NiJ9.signed.qr' });
      // Past a level-M QR's 2,331 bytes it's refused as entered, not on every reprint after.
      const codes = [await code(recordEInvoiceNow(ctx, { ...entry, qr: 'x'.repeat(2332) })), await code(recordEInvoiceNow(ctx, entry)),
        await code(recordEInvoiceNow(ctx, entry))];
      const live = invoicePrint.layout(await invoicePrint.read(ctx, id), 'a4');
      const cancel = () => cancelInvoiceNow(ctx, { id, businessDate: DATE, reason: 'Billed twice' });
      codes.push(await code(cancel()), await code(cancelEInvoiceNow(ctx, { id })), await code(cancelEInvoiceNow(ctx, { id })));
      const gone = invoicePrint.layout(await invoicePrint.read(ctx, id), 'a4');
      codes.push(await code(cancel()));
      seen = { before, live, gone, codes };
      throw new RolledBack();
    }, canceller).catch((e: unknown) => {
      if (!(e instanceof RolledBack)) throw e;
    });
    if (seen === undefined) throw new Error('the invoice was not laid out');
    expect(seen.codes).toEqual(['qr_too_long', 'ok', 'irn_recorded', 'irn_live', 'ok', 'irn_cancelled', 'ok']);
    const qrs = (b: readonly PrintBlock[]) => b.filter((x) => x.kind === 'qr');
    expect([qrs(seen.before), qrs(seen.live), qrs(seen.gone)]).toEqual([[], [{ kind: 'qr', text: 'eyJhbGciOiJSUzI1NiJ9.signed.qr', width: 96 }], []]);
    // Stored lower case, and printed with its acknowledgement.
    expect(JSON.stringify(seen.live)).toContain(IRN.toLowerCase());
    expect(JSON.stringify(seen.live)).toContain('112410012345678');
    expect(JSON.stringify(seen.gone)).toContain('IRN cancelled on the portal');
    // The print thread draws the QR as a PNG image in the PDF; with the IRN cancelled there is none.
    const images = async (b: readonly PrintBlock[]) => (Buffer.from(await printing.render(b, 'a4', 'e-invoice')).toString('latin1')
      .match(/\/Subtype\s*\/Image/g) ?? []).length;
    // A PNG with alpha embeds as the image and its soft mask, so at least one.
    expect(await images(seen.live)).toBeGreaterThan(0);
    expect(await images(seen.gone)).toBe(0);
  }, 60_000);
});
