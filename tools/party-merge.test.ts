// RAD-278 D-073: two records of one customer merged. The other record is switched off and points at the one kept;
// nothing posted is rewritten. On a real PostgreSQL as the runtime login; every name, number and phone is the test's own.
import { randomBytes, randomUUID } from 'node:crypto';
import { changeParty, listPartiesPage, mergeParty, openFinancialYear, partiesWithPhone, partyMerges, partyWithPhone, postEntry, recordPayment, setCompanyProfile } from '@radcore/lib-accounts';
import { addInvoice, addOrder, postInvoiceNow } from '@radcore/lib-sales';
import { moneyString, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { AppError, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS } from '../packages/lib-platform/src/permissions.ts';
import { postedDelivery } from './delivered-fixture.ts';
import { owners } from './owner-fixture.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const AS: Principal = { kind: 'user', userId: randomUUID(), permissions: PERMISSIONS.map((p) => p.key) };
const DAY = '2026-11-12';
const m = (s: string) => moneyString().parse(s);
const phone = () => `+9198${String(randomBytes(4).readUInt32BE() % 100_000_000).padStart(8, '0')}`;

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the merge tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('merging two records of one customer', { timeout: 30_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => { await Promise.all([pool.end(), su.end()]); });
  const as = (p: Principal) => <R>(fn: (ctx: Ctx) => Promise<R>) => runInTransaction(db, WRITE, p, randomUUID(), fn);
  const run = as(AS);
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));
  const owned = async (sql: string, values: unknown[]) => {
    const c = await su.connect();
    try {
      await c.query('begin');
      await c.query("set local app.principal = 'system:test'");
      const { rows } = await c.query<{ id: string }>(sql, values);
      await c.query('commit');
      return rows[0]?.id ?? '';
    } finally {
      c.release();
    }
  };
  const party = (o: { supplier?: boolean; pan?: string; gstin?: string; phone?: string } = {}) => owned(
    'insert into radcore.parties (name, customer, supplier, state_code, pan, gstin, phone) values ($1, true, $2, $3, $4, $5, $6) returning id',
    [`Test party ${randomUUID()}`, o.supplier ?? false, '29', o.pan ?? null, o.gstin ?? null, o.phone ?? null]);
  const merge = (id: string, into: string | null) => run((ctx) => mergeParty(ctx, { id, into, reason: 'One customer, entered twice' }));
  const row = async (id: string) => (await su.query<{ active: boolean; into: string | null }>(
    'select active, merged_into as "into" from radcore.parties where id = $1', [id])).rows[0];
  const cash = async () => (await su.query<{ id: string }>("select id from radcore.accounts where system_key = 'cash'")).rows[0]?.id ?? '';
  const receive = async (partyId: string, amount: string) => {
    const accountId = await cash();
    return run((ctx) => recordPayment(ctx, { kind: 'receipt', partyId, businessDate: DAY, amount: m(amount), tds: m('0.00'), accountId }));
  };

  beforeAll(async () => {
    await owners(su, AS);
    await run(async (ctx) => {
      await openFinancialYear(ctx, DAY);
      await setCompanyProfile(ctx, { legalName: 'Radboards Pvt Ltd', gstin: '27AAPFU0939F1ZV', addressLine1: 'Plot 4, Bhosari MIDC',
        addressLine2: null, city: 'Pune', pincode: '411019', reason: 'A test' });
    });
  });

  it('finishes work open on the merged record, and takes no new order for it', async () => {
    const d = await postedDelivery(run, su, DAY);
    const into = await party();
    await merge(d.partyId, into);
    const line = { itemId: d.itemId, qty: quantityString().parse('1'), rate: unitPriceString().parse('80000'),
      discountPercent: percentString({ max: '100' }).parse('0') };
    expect(await code(run((ctx) => addOrder(ctx, { partyId: d.partyId, businessDate: DAY, notes: null, lines: [line] })))).toBe('not_a_customer');
    const { id } = await run((ctx) => addInvoice(ctx, { partyId: d.partyId, businessDate: DAY, notes: null,
      lines: [{ deliveryLineId: d.deliveryLineId, qty: quantityString().parse('1') }] }));
    await run((ctx) => postInvoiceNow(ctx, { id }));
    // Its unpaid invoice now keeps it from being merged again.
    await merge(d.partyId, null);
    expect(await code(merge(d.partyId, into))).toBe('merge_refused');
  });

  it('refuses a record with an unused credit', async () => {
    const credited = await party();
    await run((ctx) => postEntry(ctx, { kind: 'credit_note', businessDate: DAY, source: { table: 'credit_notes', id: randomUUID() },
      lines: [{ account: { system: 'sales' }, debit: m('100.00') }, { account: { system: 'debtors' }, partyId: credited, credit: m('100.00') }] }));
    expect(await code(merge(credited, await party()))).toBe('merge_refused');
  });

  it('switches the other record off, keeps the pointer, refuses switching it on, and undoes both', async () => {
    const [from, into] = [await party(), await party()];
    expect(await code(as({ ...AS, permissions: [] })((ctx) => mergeParty(ctx, { id: from, into, reason: 'x' })))).toBe('forbidden');
    await merge(from, into);
    expect(await row(from)).toEqual({ active: false, into });
    expect(await run((ctx) => partyMerges(ctx, { id: into }))).toMatchObject({ into: null, from: [{ id: from }] });
    expect(await run((ctx) => partyMerges(ctx, { id: from }))).toMatchObject({ into: { id: into }, from: [] });
    expect(await code(run((ctx) => changeParty(ctx, { id: from, active: true })))).toBe('merged_party');
    await merge(from, null);
    expect(await row(from)).toEqual({ active: true, into: null });
    expect(await code(merge(from, null))).toBe('merge_refused');
  });

  it('refuses a supplier, a system party, a GSTIN given up, two PANs, money open and a second step', async () => {
    const plain = await party();
    const walkIn = await owned("select id from radcore.parties where system_key = 'walk_in'", []);
    const paid = await party();
    await receive(paid, '100.00');
    const [a, b, c] = [await party(), await party(), await party()];
    await merge(a, b);
    const refused: [string, string][] = [
      [plain, plain], [await party({ supplier: true }), plain], [plain, await party({ supplier: true })],
      [await party({ gstin: '29AAACR5055K1Z3', pan: 'AAACR5055K' }), plain],
      [await party({ pan: 'AAAPA1111A' }), await party({ pan: 'AAAPB2222B' })],
      [paid, plain],
      [a, c], [c, a], [b, c],
    ];
    const got = [];
    for (const [from, into] of refused) got.push(await code(merge(from, into)));
    expect(got).toEqual(refused.map(() => 'merge_refused'));
    expect([await code(merge(walkIn, plain)), await code(merge(plain, walkIn))]).toEqual(['system_party', 'system_party']);
    // The kept record may hold the GSTIN, and one PAN alone says nothing against the merge.
    expect(await code(merge(await party({ pan: 'AAAPA1111A' }), await party()))).toBe('ok');
  });

  it('answers a merged record’s phone with the customer kept, once', async () => {
    const [shared, other] = [phone(), phone()];
    const into = await party({ phone: shared });
    const [x, y] = [await party({ phone: shared }), await party({ phone: other })];
    await merge(x, into);
    await merge(y, into);
    for (const p of [shared, other]) {
      expect((await run((ctx) => partiesWithPhone(ctx, p))).map((r) => r.id)).toEqual([into]);
      expect(await run((ctx) => partyWithPhone(ctx, p))).toBe(into);
      // The screens' lookup (the counter's "Find by mobile number", the walk-in form, a new party's box) too.
      const listed = await run((ctx) => listPartiesPage(ctx, { filter: { phone: p, sellsTo: true, active: true }, limit: 10 }));
      expect(listed.items.map((r) => r.id)).toEqual([into]);
    }
    await run((ctx) => changeParty(ctx, { id: into, active: false }));
    expect(await run((ctx) => partyWithPhone(ctx, other))).toBeNull();
  });

  it('counts cash taken on a merged record in the kept customer’s day (section 269ST), and the other way', async () => {
    const [from, into] = [await party(), await party()];
    await merge(from, into);
    expect((await receive(from, '150000.00')).status).toBe('posted');
    // Over the day's limit: held for approval (RAD-152).
    expect((await receive(into, '60000.00')).status).toBe('pending_approval');
    expect((await receive(from, '60000.00')).status).toBe('pending_approval');
  });
});
