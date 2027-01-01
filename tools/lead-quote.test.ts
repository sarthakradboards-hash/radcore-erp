// RAD-229 (BRD AC-04) on a real PostgreSQL, as the runtime login, through the API: a lead quoted. Its party is found in
// Masters by GSTIN or phone, or made there; a lead makes one party and one quote, however often and however many at once
// it's asked. Each test makes its own lead, party and item.
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { addParty, openFinancialYear, setCompanyProfile } from '@radcore/lib-accounts';
import { gstinCheckChar, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { captureEnquiry, followUpDone, leadById, leadConverted, moveLeadStage } from '@radcore/lib-crm';
import { putGstRate } from '@radcore/lib-gst';
import { loadConfig, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { acceptQuoteNow, b2cLimit, listOrdersPage, quoteFromLead, sendQuoteNow } from '@radcore/lib-sales';
import { addCategory, addItem } from '@radcore/lib-stock';
import { testSettings } from '@radcore/test-helpers';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp, listen } from '../apps/api/src/app.ts';
import crmRoutes from '../apps/api/src/routes/crm.ts';
import salesRoutes from '../apps/api/src/routes/sales.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
// A fixed past day, so no test reads the run date (RC-156).
const DATE = '2026-11-15';
const KEYS = ['sales:read', 'sales:write', 'leads:read', 'leads:write', 'parties:write', 'items:write', 'cost:read', 'pii:read'];
const HSN = `8711${String(randomInt(10_000)).padStart(4, '0')}`;
const person = (keys = KEYS, ownScope: string[] = []): Principal => ({ kind: 'user', userId: randomUUID(), permissions: keys, ownScope });
const tag = () => randomBytes(8).toString('hex').toUpperCase();
const mobile = () => `+919${String(randomInt(1_000_000_000)).padStart(9, '0')}`;
const gstin = () => {
  const letters = (n: number) => Array.from({ length: n }, () => String.fromCharCode(65 + randomInt(26))).join('');
  const body = `27${letters(3)}C${letters(1)}${String(randomInt(10_000)).padStart(4, '0')}${letters(1)}1Z`;
  return `${body}${gstinCheckChar(body)}`;
};

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the lead quote tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('quoting a lead', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 6 });
  const db = createDatabase(pool);
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const staff = person();
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal = staff) => runInTransaction(db, WRITE, as, randomUUID(), fn);
  /** A new item to quote. */
  const item = () => run(async (ctx) => {
    const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
    return (await addItem(ctx, { sku: `LQ-${tag()}`, name: 'Electric scooter', categoryId, hsn: HSN, unit: 'NOS', barcode: null,
      serialised: false, hasChassis: false, purchasePrice: unitPriceString().parse('50000') })).id;
  });

  /** A request through the API, so a refusal is checked as declared on its route, not answered as a 500. */
  const http = async (method: string, path: string, body?: unknown, as: Principal = staff) => {
    const config = loadConfig(testSettings(), 'api');
    const app = createApp(config, { info: () => undefined, error: () => undefined },
      { db, authenticate: async () => as, routes: [...salesRoutes, ...crmRoutes] });
    const server = await listen(app, 0, '127.0.0.1');
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        headers: { 'content-type': 'application/json', origin: config.publicOrigin, 'sec-fetch-site': 'same-origin', 'idempotency-key': randomUUID() } });
      return { status: res.status, body: await res.json() as Record<string, never> };
    } finally {
      await server.stop();
    }
  };
  const lead = async (o: { phone?: string; name?: string | null; as?: Principal } = {}) => {
    const phone = o.phone ?? mobile();
    const name = o.name === undefined ? `Lead ${tag()}` : o.name;
    const { id = '' } = await run((ctx) => captureEnquiry(ctx, { phone, source: 'manual', ...(name === null ? {} : { name }) }), o.as);
    return { id, phone };
  };
  const party = (o: { phone?: string; gstin?: string }) => run((ctx) => addParty(ctx, { name: `Party ${tag()}`, kinds: ['customer'],
    gstin: o.gstin ?? null, pan: null, composition: false, stateCode: '27', phone: o.phone ?? null, email: null, addressLine1: null,
    addressLine2: null, city: null, pincode: null })).then((p) => p.id);
  const quoteBody = async (extra: object = {}) => ({ businessDate: DATE, validUntil: null, notes: null, stateCode: '27', addressLine1: '4 Test Road', city: 'Pune', pincode: '411019', lines: [{ itemId: await item(),
    qty: quantityString().parse('1'), rate: unitPriceString().parse('70000'), discountPercent: percentString({ max: '100' }).parse('0') }], ...extra });
  const quote = async (leadId: string, extra: object = {}, as?: Principal) =>
    http('POST', `/sales/leads/${leadId}/quote`, await quoteBody(extra), as);
  const listed = async (path: string, leadId: string) => (await http('GET',
    `${path}?input=${encodeURIComponent(JSON.stringify({ filter: { leadId }, limit: 10 }))}`)).body as unknown as { items: { id: string }[] };
  const made = (leadId: string) => listed('/sales/quotes', leadId);
  /** A quote sent and declined, without the company's profile that sending needs. */
  const decline = async (quoteId: string, status = 'declined') => {
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      await c.query(`update radcore.sales_quotes set status = $3, number = $2, place_of_supply = '27', taxable = 70000,
        cgst = 1750, sgst = 1750, igst = 0, round_off = 0, total = 73500 where id = $1`, [quoteId, `QT/T/${tag()}`, status]);
      await c.query('commit');
    } finally {
      c.release();
    }
  };
  const partiesOn = async (phone: string) => (await pool.query<{ n: string }>('select count(*) n from radcore.parties where phone = $1', [phone])).rows[0]?.n;

  it('makes the customer and a draft quote, converts the lead, and answers the same quote when asked again', async () => {
    const l = await lead();
    const first = await quote(l.id);
    expect(first).toMatchObject({ status: 200, body: { partyCreated: true, existing: false } });
    const { quoteId, partyId } = first.body as unknown as { quoteId: string; partyId: string };
    expect((await http('GET', `/leads/${l.id}`)).body).toMatchObject({ stage: 'converted', partyId });
    expect((await quote(l.id)).body).toEqual({ quoteId, partyId, partyCreated: false, existing: true });
    expect((await http('GET', `/sales/quotes/${quoteId}`)).body).toMatchObject({ leadId: l.id });
    expect((await made(l.id)).items.map((q) => q.id)).toEqual([quoteId]);
    expect(await partiesOn(l.phone)).toBe('1');
  });

  it('keeps the follow-up when quoted, and brings the lead back due today when the quote is declined or expires', async () => {
    for (const outcome of ['declined', 'expired'] as const) {
      const l = await lead();
      await run((ctx) => followUpDone(ctx, { id: l.id, nextOn: '2099-01-01' }));
      const { quoteId } = (await quote(l.id)).body as unknown as { quoteId: string };
      const now = () => su.query<{ stage: string; on: string | null; due: boolean }>("select stage, follow_up_on::text as on, follow_up_on = (updated_at at time zone 'Asia/Kolkata')::date as due from radcore.leads where id = $1", [l.id]).then((r) => r.rows[0]);
      expect(await now()).toEqual({ stage: 'converted', on: '2099-01-01', due: false });
      // Marked sent without the company's profile, as decline() does.
      await decline(quoteId, 'sent');
      expect((await http('POST', `/sales/quotes/${quoteId}/close`, { outcome })).status).toBe(200);
      // Due the day it was closed.
      expect(await now()).toMatchObject({ stage: 'interested', due: true });
    }
    // A booking, unlike a quote, ends the follow-up even after one.
    const l = await lead();
    await run((ctx) => followUpDone(ctx, { id: l.id, nextOn: '2099-01-01' }));
    await quote(l.id);
    await run((ctx) => leadConverted(ctx, l.id, 'Booked'));
    // A lost lead quoted again is due the day it was quoted.
    const gone = await lead();
    const reason = (await su.query<{ id: string }>("select id from radcore.lead_lost_reasons where label = 'Price'")).rows[0]?.id ?? '';
    await run((ctx) => moveLeadStage(ctx, { id: gone.id, stage: 'lost', lostReasonId: reason }));
    await quote(gone.id);
    expect((await su.query<{ due: boolean }>("select follow_up_on = (updated_at at time zone 'Asia/Kolkata')::date as due from radcore.leads where id = $1", [gone.id])).rows[0]?.due).toBe(true);
    // Enquiring again once booked brings no reminder.
    await run((ctx) => captureEnquiry(ctx, { phone: l.phone, source: 'manual' }));
    expect((await http('GET', `/leads/${l.id}`)).body).toMatchObject({ stage: 'converted', followUpOn: null });
  });

  it('lists the order the quote becomes under the lead, and stops its reminders', async () => {
    const l = await lead();
    await run((ctx) => followUpDone(ctx, { id: l.id, nextOn: '2099-01-01' }));
    const { quoteId } = (await quote(l.id)).body as unknown as { quoteId: string };
    // Sending needs the company's profile, one row every test file shares, so this rolls back.
    const rolledBack = new Error('rolled back');
    await expect(run(async (ctx) => {
      await setCompanyProfile(ctx, { legalName: 'Radboards Pvt Ltd', gstin: '27AAPFU0939F1ZV', addressLine1: 'Plot 4, Bhosari MIDC',
        addressLine2: null, city: 'Pune', pincode: '411019', reason: 'A test' });
      await openFinancialYear(ctx, DATE);
      await putGstRate(ctx, { hsn: HSN, effectiveFrom: DATE, rate: percentString().parse('5'), source: 'Test', note: null, reason: 'Test' });
      const page = () => listOrdersPage(ctx, { filter: { leadId: l.id }, limit: 10 });
      expect((await page()).items).toEqual([]);
      await sendQuoteNow(ctx, { id: quoteId });
      const { orderId } = await acceptQuoteNow(ctx, { id: quoteId, businessDate: DATE });
      expect((await page()).items.map((o) => o.id)).toEqual([orderId]);
      expect((await leadById(ctx, { id: l.id })).followUpOn).toBeNull();
      throw rolledBack;
    }, person([...KEYS, 'company:manage', 'gst:write']))).rejects.toBe(rolledBack);
  });

  it('makes one customer and one quote of two requests at once', async () => {
    const l = await lead();
    const both = await Promise.all([quote(l.id), quote(l.id)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(new Set(both.map((r) => (r.body as unknown as { quoteId: string }).quoteId)).size).toBe(1);
    // One made it; the other is told it was already there.
    expect(both.map((r) => (r.body as unknown as { existing: boolean }).existing).sort()).toEqual([false, true]);
    expect((await made(l.id)).items).toHaveLength(1);
    expect(await partiesOn(l.phone)).toBe('1');
  });

  it('links the party that holds the GSTIN, else the one with the phone', async () => {
    const number = gstin();
    const byGstin = await party({ gstin: number });
    const first = await lead();
    await party({ phone: first.phone });
    expect((await quote(first.id, { gstin: number, stateCode: undefined })).body).toMatchObject({ partyId: byGstin, partyCreated: false });

    const second = await lead();
    const byPhone = await party({ phone: second.phone });
    expect((await quote(second.id)).body).toMatchObject({ partyId: byPhone, partyCreated: false });
  });

  it('never drops a typed GSTIN: a party found without it is for the person to choose', async () => {
    const l = await lead();
    const phoneOnly = await party({ phone: l.phone });
    const number = gstin();
    expect(await quote(l.id, { gstin: number })).toMatchObject({ status: 422, body: { code: 'choose_party' } });
    const first = (await quote(l.id, { partyId: phoneOnly })).body as unknown as { quoteId: string };
    // Once the lead has a party, a GSTIN it doesn't hold is still asked about.
    await decline(first.quoteId);
    expect(await quote(l.id, { gstin: number })).toMatchObject({ body: { code: 'choose_party' } });
  });

  it('quotes a lead again once its quote is declined, and then answers the new one', async () => {
    const l = await lead();
    const first = (await quote(l.id)).body as unknown as { quoteId: string; partyId: string };
    await decline(first.quoteId);
    const second = (await quote(l.id)).body as unknown as { quoteId: string };
    expect(second).toMatchObject({ partyId: first.partyId, partyCreated: false });
    expect(second.quoteId).not.toBe(first.quoteId);
    expect((await quote(l.id)).body).toMatchObject({ quoteId: second.quoteId });
    expect((await made(l.id)).items).toHaveLength(2);
  });

  it('asks which, when several parties have the phone', async () => {
    const l = await lead();
    const one = await party({ phone: l.phone });
    await party({ phone: l.phone });
    expect(await quote(l.id)).toMatchObject({ status: 422, body: { code: 'choose_party' } });
    expect((await quote(l.id, { partyId: one })).body).toMatchObject({ partyId: one });
  });

  it('refuses a lead that isn’t theirs, and making a customer without parties:write, leaving nothing behind', async () => {
    const owner = person();
    const l = await lead({ as: owner });
    const other = person(KEYS, ['leads:read', 'leads:write']);
    expect(await quote(l.id, {}, other)).toMatchObject({ status: 404, body: { code: 'not_found' } });
    const noParties = person(KEYS.filter((k) => k !== 'parties:write'));
    expect(await quote(l.id, {}, noParties)).toMatchObject({ status: 403, body: { code: 'forbidden' } });
    const bad = await quote(l.id, { lines: [{ itemId: randomUUID(), qty: '1', rate: '1', discountPercent: '0' }] });
    expect(bad.body).toMatchObject({ code: 'unknown_item' });
    expect(await partiesOn(l.phone)).toBe('0');
    expect((await http('GET', `/leads/${l.id}`)).body).toMatchObject({ stage: 'new', partyId: null });
  });

  /** Rule 46 on a quote (RAD-235): the company, year and GST rate it needs are shared rows, so each check rolls back. */
  const atLimit = async (rate: string, extra: object, as?: { gstin?: string; party?: boolean }) => {
    const rolledBack = new Error('rolled back');
    let result: unknown;
    await expect(run(async (ctx) => {
      await setCompanyProfile(ctx, { legalName: 'Radboards Pvt Ltd', gstin: '27AAPFU0939F1ZV', addressLine1: 'Plot 4, Bhosari MIDC',
        addressLine2: null, city: 'Pune', pincode: '411019', reason: 'A test' });
      await putGstRate(ctx, { hsn: HSN, effectiveFrom: DATE, rate: percentString().parse('5'), source: 'Test', note: null, reason: 'Test' });
      const { id: categoryId } = await addCategory(ctx, { name: `Test ${tag()}` });
      const { id: itemId } = await addItem(ctx, { sku: `LQ-${tag()}`, name: 'Electric scooter', categoryId, hsn: HSN, unit: 'NOS', barcode: null,
        serialised: false, hasChassis: false, purchasePrice: unitPriceString().parse('1000') });
      const { id } = (await captureEnquiry(ctx, { phone: mobile(), source: 'manual', name: `Lead ${tag()}` })) as { id: string };
      const partyId = as?.party === true ? (await addParty(ctx, { name: `Party ${tag()}`, kinds: ['customer'], gstin: null, pan: null, composition: false,
        stateCode: '27', phone: null, email: null, addressLine1: null, addressLine2: null, city: null, pincode: null })).id : undefined;
      try {
        result = await quoteFromLead(ctx, { id, businessDate: DATE, validUntil: null, notes: null, texts: [], lines: [{ itemId, qty: quantityString().parse('1'),
          rate: unitPriceString().parse(rate), discountPercent: percentString({ max: '100' }).parse('0') }], ...(partyId === undefined ? {} : { partyId }), ...extra } as never);
      } catch (e) {
        result = e;
      }
      throw rolledBack;
    }, person([...KEYS, 'company:manage', 'gst:write']))).rejects.toBe(rolledBack);
    return result as { partyCreated?: boolean; code?: string; issues?: { path: string[] }[] };
  };
  const ADDRESS = { addressLine1: '4 Test Road', city: 'Pune', pincode: '411019' };

  it('asks a new customer’s address at the limit, and not just below it', async () => {
    expect(await atLimit('47619.05', {})).toMatchObject({ code: 'buyer_details_required' }); // 50,000.00 with 5% GST
    expect(await atLimit('47618.10', {})).toMatchObject({ partyCreated: true });
    expect(await atLimit('47000', {})).toMatchObject({ partyCreated: true });
    const refused = await atLimit('70000', { city: 'Pune' });
    expect(refused.issues?.map((i) => i.path[0]).sort()).toEqual(['addressLine1', 'pincode']);
    expect(await atLimit('70000', ADDRESS)).toMatchObject({ partyCreated: true });
  });

  it('asks no address of a registered buyer or an existing customer', async () => {
    expect(await atLimit('70000', { gstin: gstin() })).toMatchObject({ partyCreated: true });
    expect(await atLimit('70000', {}, { party: true })).toMatchObject({ partyCreated: false });
  });

  it('answers the limit it judges by to anyone who can read sales', async () => {
    const mine = await run((ctx) => b2cLimit(ctx), person(['sales:read']));
    expect(mine).toEqual({ limit: '50000.00', basis: 'invoice_value' });
  });

  it('asks for a name when the lead has none', async () => {
    const l = await lead({ name: null });
    expect(await quote(l.id)).toMatchObject({ body: { code: 'invalid_input' } });
    expect((await quote(l.id, { name: 'Asha Rao' })).body).toMatchObject({ partyCreated: true });
  });
});
