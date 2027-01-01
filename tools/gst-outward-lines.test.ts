// RAD-154 PR 1 (M5-04; ADR-010 §2, §3; RC-107) on a real PostgreSQL as the runtime login: what GSTR-1 reads. A rate's
// supply kind (a 0% rate is nil-rated, never a sale at 0%), frozen on the invoice line at posting, and gst_outward_lines,
// every posted invoice and credit-note line with its document's frozen buyer and dates. Each test makes its own item.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { moneyString, percentString, quantityString } from '@radcore/lib-common';
import { gstReportExports, gstr1Of, hsnSummaryReport, putGstRate } from '@radcore/lib-gst';
import { setGstRate } from '@radcore/lib-gst/contract';
import { AppError, Settings, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { addCreditNote, addInvoice, postInvoiceNow } from '@radcore/lib-sales';
import { addPlace } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { postedDelivery } from './delivered-fixture.ts';
import { owners } from './owner-fixture.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const DATE = '2026-11-15';
const KEYS = ['gst:returns', 'sales:read', 'sales:write', 'deliveries:write', 'invoices:write', 'credit_notes:write', 'parties:write', 'parties:manage', 'items:write',
  'locations:write', 'gst:write', 'cost:read'];
const staff: Principal = { kind: 'user', userId: randomUUID(), permissions: KEYS };
const q = (s: string) => quantityString().parse(s);

it('takes a supply kind that agrees with the rate: taxable above 0%, nil, exempt or non-GST at 0%', () => {
  const rate = { hsn: '8711', effectiveFrom: '2026-04-01', rate: '0', source: 'Notification 2/2017-CT(R)', note: null, reason: 'Test' };
  const ok = (v: object) => setGstRate.input.safeParse({ ...rate, ...v }).success;
  expect([ok({}), ok({ supplyKind: 'exempt' }), ok({ supplyKind: 'non_gst' }), ok({ supplyKind: 'taxable' }), ok({ rate: '5', supplyKind: 'nil' }),
    ok({ rate: '5', supplyKind: 'taxable' })]).toEqual([true, true, true, false, false, true]);
});

describe.skipIf(!url || !superUrl)('what GSTR-1 reads', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  beforeAll(() => owners(su, staff));
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>, as: Principal = staff) => runInTransaction(db, WRITE, as, randomUUID(), fn);
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code
    : (e as { cause?: { constraint?: string } }).cause?.constraint ?? (e as { constraint?: string }).constraint ?? String(e)));
  const kindOf = async (hsn: string) => (await su.query<{ k: string }>('select supply_kind k from radcore.gst_rates where hsn = $1', [hsn])).rows[0]?.k;
  const code8 = () => `97${String(randomBytes(4).readUInt32BE() % 1_000_000).padStart(6, '0')}`;

  it('stores a 0% rate as nil unless it says exempt, and refuses a taxable row at 0%', async () => {
    const [zero, exempt, five] = [code8(), code8(), code8()];
    const put = (hsn: string, rate: string, supplyKind?: 'exempt') => run((ctx) => putGstRate(ctx, { hsn, effectiveFrom: '2026-04-01',
      rate: percentString().parse(rate), source: 'Test', note: null, reason: 'Test', ...(supplyKind === undefined ? {} : { supplyKind }) }));
    await put(zero, '0');
    await put(exempt, '0', 'exempt');
    await put(five, '5');
    expect([await kindOf(zero), await kindOf(exempt), await kindOf(five)]).toEqual(['nil', 'exempt', 'taxable']);
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.principal', 'system:test', true)");
      expect(await code(c.query("update radcore.gst_rates set supply_kind = 'taxable' where hsn = $1", [zero]))).toBe('ck_gst_rates_supply_kind');
    } finally {
      await c.query('rollback');
      c.release();
    }
  });

  const outward = async (invoiceId: string) => (await pool.query<{ t: string; kind: string; uqc: string; taxable: string; igst: string;
    cgst: string; invoice: string | null; late: boolean }>(`select document_table t, supply_kind kind, uqc, taxable::text, igst::text, cgst::text,
      invoice_number invoice, late from radcore.gst_outward_lines where invoice_id = $1 order by document_table desc`, [invoiceId])).rows;

  // The architect on #444: the kind is required once a line has its rate, so a posting that leaves it out is refused, and
  // nothing guesses it from the rate. A draft line filled as posting fills it, all but the kind, then with it.
  it('refuses an invoice line given its rate without its supply kind', async () => {
    const at = await postedDelivery(run, su, DATE);
    const { id } = await run((ctx) => addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null,
      lines: [{ deliveryLineId: at.deliveryLineId, qty: q('1') }] }));
    const c = await su.connect();
    const fill = (kind: string | null) => c.query(`update radcore.invoice_lines set hsn = '87160000', gst_rate = 5, gst_rate_source = 'Test',
      taxable = 100, cgst = 2.5, sgst = 2.5, igst = 0, line_total = 105, cost = 0, delivery_taxable = 0, delivery_gst = 0, supply_kind = $2
      where invoice_id = $1`, [id, kind]);
    try {
      await c.query('begin');
      await c.query("select set_config('app.principal', 'system:test', true)");
      await c.query('savepoint s');
      const without = await code(fill(null));
      await c.query('rollback to savepoint s');
      expect([without, await code(fill('taxable'))]).toEqual(['ck_invoice_lines_supply_kind', 'ok']);
    } finally {
      await c.query('rollback');
      c.release();
    }
  });

  // The architect's condition on the paired CHECK: a posted line always has its rate (posted_lines_rated, at commit), so
  // its kind is always required. Raw, as sales-invoices' commit-check test posts one: a header of zeros, its line unrated.
  it('refuses at commit an invoice posted with a line that has no rate, and a credit note has the same guard', async () => {
    const at = await postedDelivery(run, su, DATE);
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.principal', 'system:test', true)");
      const { rows: [inv] } = await c.query<{ id: string }>(`insert into radcore.invoices (party_id, owner, business_date)
        values ($1, 'system:test', '${DATE}') returning id`, [at.partyId]);
      await c.query(`insert into radcore.invoice_lines (invoice_id, line_no, delivery_line_id, item_id, qty, rate) values ($1, 1, $2, $3, 1, 1000)`,
        [inv?.id, at.deliveryLineId, at.itemId]);
      await c.query(`update radcore.invoices set status = 'posted', number = $2, issuer_gstin = '27AAPFU0939F1ZV', place_of_supply = '27'
        where id = $1`, [inv?.id, `T/${randomBytes(3).toString('hex')}`]);
      expect(await code(c.query('set constraints all immediate'))).toBe('invoice_lines_rated');
    } finally {
      await c.query('rollback');
      c.release();
    }
    const { rows } = await su.query<{ t: string }>(`select c.relname t from pg_trigger g join pg_class c on c.oid = g.tgrelid
      where g.tgname = 'posted_lines_rated' order by 1`);
    expect(rows.map((r) => r.t)).toEqual(['credit_notes', 'invoices']);
  });

  // The architect on #457: Table 13 counts job-work challans too, through gst_documents_issued, with the portal's type.
  it('lists posted and cancelled job-work challans in gst_documents_issued as delivery challans for job work, and no draft', async () => {
    const at = await postedDelivery(run, su, DATE);
    const place = (kind: 'store' | 'stores') => run((ctx) => addPlace(ctx, { code: `J${randomBytes(6).toString('hex').toUpperCase()}`,
      name: `Place ${randomBytes(3).toString('hex')}`, kind }));
    const places = [await place('store'), await place('stores')];
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("select set_config('app.principal', 'system:test', true)");
      // Each made a draft, then posted and cancelled as its own guards allow; rolled back before the commit checks run.
      const challan = async (status: string, n: string) => {
        const id = (await c.query<{ id: string }>(`insert into radcore.job_work_challans (from_id, to_id, party_id, business_date)
          values ($1, $2, $3, '${DATE}') returning id`, [places[0]?.id, places[1]?.id, at.partyId])).rows[0]?.id ?? '';
        if (status !== 'draft') await c.query("update radcore.job_work_challans set status = 'posted', number = $2 where id = $1", [id, n]);
        if (status === 'cancelled') await c.query("update radcore.job_work_challans set status = 'cancelled', cancelled_at = now() where id = $1", [id]);
        return id;
      };
      const tag = randomBytes(3).toString('hex');
      const ids = [await challan('posted', `JWC/T${tag}/00001`), await challan('cancelled', `JWC/T${tag}/00002`), await challan('draft', '')];
      const { rows } = await c.query<{ t: string; n: string; s: string }>(`select document_type t, document_number n, status s
        from radcore.gst_documents_issued where document_id = any($1::uuid[]) order by document_number`, [ids]);
      expect(rows).toEqual([{ t: 'Delivery Challan for job work', n: `JWC/T${tag}/00001`, s: 'posted' },
        { t: 'Delivery Challan for job work', n: `JWC/T${tag}/00002`, s: 'cancelled' }]);
    } finally {
      await c.query('rollback');
      c.release();
    }
  });

  // Posted notes, which go through approval, are read in PR 2's builder tests.
  it('freezes a 0% line as nil and a 5% line as taxable, reads both through gst_outward_lines, and not a draft note', async () => {
    // Codes in chapter 95, which no other file's items use: other files' invoices of the month share 8716's 10,000 codes,
    // and a shared one would add a row to the HSN reads below (CI on #536).
    const own = () => `95${String(randomBytes(4).readUInt32BE() % 1_000_000).padStart(6, '0')}`;
    const [nil, taxed] = [await postedDelivery(run, su, DATE, undefined, { gst: '0', hsn: own() }), await postedDelivery(run, su, DATE, undefined,
      { hsn: own() })];
    const invoiced = async (at: typeof nil) => run(async (ctx) => {
      const { id } = await addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null,
        lines: [{ deliveryLineId: at.deliveryLineId, qty: q('1') }] });
      await postInvoiceNow(ctx, { id });
      return id;
    });
    const [nilInvoice, taxedInvoice] = [await invoiced(nil), await invoiced(taxed)];
    const frozen = async (id: string) => (await su.query<{ k: string }>('select supply_kind k from radcore.invoice_lines where invoice_id = $1', [id])).rows[0]?.k;
    expect([await frozen(nilInvoice), await frozen(taxedInvoice)]).toEqual(['nil', 'taxable']);
    expect(await outward(nilInvoice)).toEqual([{ t: 'invoices', kind: 'nil', uqc: 'NOS', taxable: '80000.00', igst: '0.00', cgst: '0.00',
      invoice: expect.stringMatching(/^INV\//) as unknown, late: false }]);
    // A value note of 1,000.00 on the taxed invoice, still a draft: not reported.
    const lineId = (await su.query<{ id: string }>('select id from radcore.invoice_lines where invoice_id = $1', [taxedInvoice])).rows[0]?.id ?? '';
    await run((ctx) => addCreditNote(ctx, { invoiceId: taxedInvoice, kind: 'value', businessDate: DATE, locationId: null, reason: 'Discount agreed',
      refund: null, lines: [{ invoiceLineId: lineId, taxable: moneyString().parse('1000') }] }));
    expect((await outward(taxedInvoice)).map((r) => [r.t, r.kind, r.taxable, r.cgst])).toEqual([['invoices', 'taxable', '80000.00', '2000.00']]);

    // GSTR-1 for the month, from the view: other files' invoices share it, so read this test's own HSN rows (Table 12 at
    // 8 digits, each item's code its own), and the nil invoice in Table 8 and nowhere in Table 7.
    const hsnOf = async (id: string) => (await su.query<{ hsn: string }>('select hsn from radcore.invoice_lines where invoice_id = $1', [id])).rows[0]?.hsn;
    const [nilHsn, taxedHsn] = [await hsnOf(nilInvoice), await hsnOf(taxedInvoice)];
    const g = await run((ctx) => gstr1Of({ ...ctx, settings: new Settings([{ key: 'gst.hsn_digits', value: '8' }]) }, { month: DATE.slice(0, 7) }));
    expect(g.table12.filter((r) => r.hsn === nilHsn || r.hsn === taxedHsn).map((r) => [r.part, r.hsn === nilHsn ? 'nil' : 'taxed', r.qty, r.taxable, r.cgst])
      .toSorted()).toEqual([['b2c', 'nil', '1', '80000.00', '0.00'], ['b2c', 'taxed', '1', '80000.00', '2000.00']]);
    expect(g.table8.some((r) => r.supply === 'intra' && r.buyer === 'unregistered' && r.kind === 'nil')).toBe(true);
    expect(g.table7.some((r) => r.rate === '0.000000')).toBe(false);
    // RAD-160's HSN summary over the day reads the same rows from the database's sums, not a draft note (ADR-009 §13).
    const hsn = await run((ctx) => hsnSummaryReport({ ...ctx, settings: new Settings([{ key: 'gst.hsn_digits', value: '8' }]) }, { from: DATE, to: DATE }));
    expect(hsn.rows.filter((r) => r.hsn === nilHsn || r.hsn === taxedHsn).map((r) => [r.part, r.hsn === nilHsn ? 'nil' : 'taxed', r.qty, r.taxable, r.cgst])
      .toSorted()).toEqual([['b2c', 'nil', '1', '80000.00', '0.00'], ['b2c', 'taxed', '1', '80000.00', '2000.00']]);
    // Its export writes the rate and quantity as the screen shows them, 5 and 1, not their columns' places (auditor-2 on #547).
    const dir = await mkdtemp(join(tmpdir(), 'hsn-'));
    try {
      const path = join(dir, 'hsn.csv');
      await run((ctx) => gstReportExports[0]?.write({ ...ctx, settings: new Settings([{ key: 'gst.hsn_digits', value: '8' }]) }, { from: DATE, to: DATE },
        path, 1000) ?? Promise.reject(new Error('no export')));
      const lines = (await readFile(path, 'utf8')).replace(/^﻿/, '').trimEnd().split('\n');
      expect(lines.filter((l) => l.includes(`,${taxedHsn ?? '-'},`) || l.includes(`,${nilHsn ?? '-'},`)).map((l) => l.split(',').slice(3, 6)).toSorted())
        .toEqual([['0', '1', '80000.00'], ['5', '1', '80000.00']]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    // A day with none of them: neither code.
    expect((await run((ctx) => hsnSummaryReport(ctx, { from: '2026-11-14', to: '2026-11-14' }))).rows.some((r) => r.hsn.startsWith(taxedHsn ?? '-'))).toBe(false);
  });

  // auditor-2 on #482: one 9A row end to end, through gst_invoice_amendments and the invoice's own outward lines. The
  // amendment is written straight in (its route needs a filed month, tools/invoice-amendments.test.ts's own database).
  it('reports a posted invoice amended in a later month in that month’s 9A, with its own lines and both GSTINs', async () => {
    const at = await postedDelivery(run, su, DATE);
    const id = await run(async (ctx) => {
      const { id: made } = await addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null,
        lines: [{ deliveryLineId: at.deliveryLineId, qty: q('1') }] });
      await postInvoiceNow(ctx, { id: made });
      return made;
    });
    const [was, now] = ['27AAPFU0939F1ZV', '27AAACR5055K1Z5'];
    await su.query(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.invoice_amendments (invoice_id, amendment_no, business_date, old_gstin, new_gstin, reason)
      select $1, 1, '2026-12-10', $2, $3, 'Wrong GSTIN' from p`, [id, was, now]);
    const number = (await su.query<{ n: string }>('select number n from radcore.invoices where id = $1', [id])).rows[0]?.n;
    const g = await run((ctx) => gstr1Of(ctx, { month: '2026-12' }));
    expect(g.table9a.filter((r) => r.originalNumber === number).map((r) => [r.originalDate, r.oldGstin, r.buyerGstin,
      r.items.map((i) => [i.taxable, i.cgst])])).toEqual([[DATE, was, now, [['80000.00', '2000.00']]]]);
  });
});
