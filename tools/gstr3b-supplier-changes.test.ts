// RAD-268 (ADR-010 §6) on PostgreSQL 16: 3B reads a purchase only from what its document stored at posting, so a supplier
// that later changes kind, GSTIN, state or stops (or starts) being overseas leaves the month as it was. In a database of
// its own, so the whole month can be compared.
import { randomUUID } from 'node:crypto';
import { addExpense, addExpenseCategory, addParty, changeParty, openFinancialYear, postExpenseNow } from '@radcore/lib-accounts';
import { createExpense, createParty, updateParty } from '@radcore/lib-accounts/contract';
import { gstinCheckChar, percentString } from '@radcore/lib-common';
import { CREDIT_FROM, gstr3bOf, putGstRate, putRcmRule } from '@radcore/lib-gst';
import { getGstr3b } from '@radcore/lib-gst/contract';
import { Settings, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { freshDatabase } from './test-database.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const SAC = '99836100'; // the overseas supplier's advertising, 18%
const FREIGHT = '99679100'; // under a reverse-charge rule, 5%
// Made up, one file's own database: [state code, PAN letters].
const gstin = (state: string, letters: string) => `${state}${letters}0001A1Z${gstinCheckChar(`${state}${letters}0001A1Z`)}`;

it.runIf(process.env['CI'] && !adminUrl)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_ADMIN_URL is not set: in CI the supplier-change tests must run, not skip');
});

describe.skipIf(!adminUrl)('3B after a supplier changes', { timeout: 60_000 }, () => {
  const own: { pool?: pg.Pool; su?: pg.Pool; db?: ReturnType<typeof createDatabase>; drop?: () => Promise<void>; account?: string; categoryId?: string;
    parties?: Record<string, string> } = {};
  const made = <T>(x: T | undefined): T => {
    if (x === undefined) throw new Error('The database is made in beforeAll');
    return x;
  };
  const clerk: Principal = { kind: 'user', userId: randomUUID(), permissions: ['gst:returns', 'gst:write', 'expenses:write', 'expenses:read',
    'accounts:write', 'parties:write', 'parties:manage'] };
  const run = <R>(fn: (ctx: Ctx) => Promise<R>, settings?: Settings) =>
    runInTransaction(made(own.db), WRITE, clerk, randomUUID(), (ctx) => fn(settings === undefined ? ctx : { ...ctx, settings }));
  const owner = (text: string, values: unknown[] = []) =>
    made(own.su).query(`with p as (select set_config('app.principal', 'system:test', true)) ${text}`, values);
  const supplier = async (name: string, o: { gstin?: string; state?: string; composition?: boolean; overseas?: boolean } = {}) =>
    (await run((ctx) => addParty(ctx, createParty.input.parse({ name, kinds: ['supplier'], gstin: o.gstin ?? null, pan: null,
      composition: o.composition ?? false, overseas: o.overseas ?? false, stateCode: o.state ?? '27', phone: null, email: null, addressLine1: null,
      addressLine2: null, city: null, pincode: null })))).id;
  /** A posted expense on credit, its supplier's GSTIN as the party has it. `tax` is CGST and SGST each, or none. */
  const spend = async (supplierId: string, o: { gstin?: string; taxable: string; rate: string; tax?: string; sac?: string; date?: string },
    settings?: Settings) => {
    const date = o.date ?? '2025-10-10';
    const file = (await owner(`insert into radcore.files (kind, store_key, filename, content_type, size, status)
      select 'expense_bill', $1, 'bill.pdf', 'application/pdf', 2048, 'ready' from p returning id`, [`expense_bill/${randomUUID()}`])).rows[0]?.id as string;
    const tax = o.tax ?? '0';
    await run(async (ctx) => {
      const { id } = await addExpense(ctx, createExpense.input.parse({ businessDate: date, supplierId, supplierInvoiceNumber: randomUUID().slice(0, 16),
        supplierInvoiceDate: date, supplierGstin: o.gstin ?? null, payFromAccountId: null, statedTotal: String(Number(o.taxable) + 2 * Number(tax)),
        fileId: file, notes: null, lines: [{ categoryId: made(own.categoryId), accountId: made(own.account), description: null, taxable: o.taxable,
          gstRate: o.rate, cgst: tax, sgst: tax, igst: '0', ...(o.sac === undefined ? {} : { sac: o.sac }) }] }));
      await postExpenseNow(ctx, { id });
    }, settings);
  };
  const month = async (m: string) => getGstr3b.output.parse(await run((ctx) => gstr3bOf(ctx, { month: m })));

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2025-11-20T06:00:00Z') });
    const fresh = await freshDatabase(adminUrl ?? '');
    own.pool = new pg.Pool({ connectionString: fresh.appUrl, max: 4 });
    own.su = new pg.Pool({ connectionString: fresh.superUrl, max: 2 });
    for (const p of [own.pool, own.su]) p.on('error', (e: Error & { code?: string }) => { if (e.code !== '57P01') throw e; });
    own.db = createDatabase(own.pool);
    own.drop = fresh.drop;
    await owner(`insert into radcore.company (legal_name, gstin, address_line1, city, pincode)
      select 'Radboards Pvt Ltd', '27AAPFU0939F1ZV', 'Plot 4, Bhosari MIDC', 'Pune', '411019' from p`);
    await owner(`insert into radcore.users (id, email, display_name, role) select $1, $2, 'accounts', 'accounts' from p`,
      [clerk.kind === 'user' ? clerk.userId : '', `${randomUUID()}@example.test`]);
    await run((ctx) => openFinancialYear(ctx, '2025-10-01'));
    own.account = (await owner("insert into radcore.accounts (name, type) select 'Spend', 'expense' from p returning id")).rows[0]?.id as string;
    await run(async (ctx) => {
      for (const [hsn, rate] of [[SAC, '18'], [FREIGHT, '5']] as const) {
        await putGstRate(ctx, { hsn, effectiveFrom: '2025-04-01', rate: percentString().parse(rate), source: 'Test', note: null, reason: 'Test' });
      }
      await putRcmRule(ctx, { prefix: FREIGHT, supplier: 'any', effectiveFrom: '2025-04-01', source: 'Test', note: null, confirmed: false,
        withdrawnFrom: null, reason: 'Test' });
      own.categoryId = (await addExpenseCategory(ctx, { name: 'Spend', credit: 'allowed', blockedClause: null, accountIds: [made(own.account)] })).id;
    });
    const [r, c, s] = [gstin('27', 'AAAAR'), gstin('27', 'AAAAC'), gstin('29', 'AAAAS')];
    const p = {
      R: await supplier('Made-up Regular', { gstin: r }),
      C: await supplier('Made-up Composition', { gstin: c, composition: true }),
      S: await supplier('Made-up Southern', { gstin: s, state: '29' }),
      U: await supplier('Made-up Unregistered'),
      V: await supplier('Made-up Transporter'),
      O: await supplier('Made-up Ads Abroad', { overseas: true, state: '96' }),
    };
    own.parties = p;
    await spend(p.R, { gstin: r, taxable: '1000', rate: '18', tax: '90' });
    await spend(p.R, { gstin: r, taxable: '300', rate: '0' });
    await spend(p.C, { gstin: c, taxable: '1000', rate: '18', tax: '90' });
    await spend(p.S, { gstin: s, taxable: '200', rate: '0' });
    await spend(p.U, { taxable: '500', rate: '0' });
    await spend(p.V, { taxable: '1000', rate: '5', sac: FREIGHT });
    await spend(p.O, { taxable: '10000', rate: '18', sac: SAC });
  }, 120_000);
  afterAll(async () => {
    vi.useRealTimers();
    await own.pool?.end();
    await own.su?.end();
    await own.drop?.();
  }, 120_000);

  it('works the month out the same after every supplier changes, both ways', async () => {
    const before = await month('2025-10');
    const heads = (igst: string, both: string) => ({ igst, cgst: both, sgst: both, cess: '0.00' });
    expect([before.t4.a5, before.t4.a2, before.t4.a3, before.t5]).toEqual([heads('0.00', '90.00'), heads('1800.00', '0.00'), heads('0.00', '25.00'),
      { inter: '200.00', intra: '1300.00' }]);
    const p = made(own.parties);
    const change = (id: string, c: Record<string, unknown>) => run((ctx) => changeParty(ctx, updateParty.input.parse({ id, ...c })));
    // Regular to composition and to another state; composition to regular; a state 29 supplier moves home; unregistered
    // registers; an unregistered transporter turns out to be overseas; the overseas one becomes an Indian company.
    await change(p['R'] as string, { composition: true, gstin: gstin('29', 'AAAAR'), stateCode: '29' });
    await change(p['C'] as string, { composition: false });
    await change(p['S'] as string, { gstin: gstin('27', 'AAAAS'), stateCode: '27' });
    await change(p['U'] as string, { gstin: gstin('27', 'AAAAU') });
    await change(p['V'] as string, { overseas: true, stateCode: '96' });
    await change(p['O'] as string, { overseas: false, gstin: gstin('29', 'AAAAO'), stateCode: '29' });
    expect(await month('2025-10')).toEqual(before);
  });

  it('claims a composition supplier’s printed tax in 4(A)(5), not Table 5, where gst.credit_from allows it', async () => {
    const own29 = gstin('27', 'AAAAW');
    const id = await supplier('Made-up Widened', { gstin: own29, composition: true });
    await spend(id, { gstin: own29, taxable: '1000', rate: '18', tax: '90', date: '2025-11-05' },
      new Settings([{ key: CREDIT_FROM.key, value: 'regular,composition' }]));
    const g = await month('2025-11');
    expect([g.t4.a5.cgst, g.t5]).toEqual(['90.00', { inter: '0.00', intra: '0.00' }]);
  });

  // So no later edit brings a live read back, for bills, expenses, returns and supplier credits alike.
  it('reads nothing of the party in gst_inward_lines', async () => {
    const def = (await made(own.su).query<{ d: string }>("select pg_get_viewdef('radcore.gst_inward_lines'::regclass) d")).rows[0]?.d;
    expect([def?.includes('supplier_credit_lines'), def?.includes('parties')]).toEqual([true, false]);
  });
});
