// RAD-167 (M5-18; ADR-009 §14; GL-118, GL-123 to GL-138) on PostgreSQL 16: a day's made-up Vyapar exports against what
// RadCore holds (the repo is public: no real export is ever a fixture). In a database of its own, since the day's
// balances are the whole company's.
import { randomUUID } from 'node:crypto';
import { compareDayNow, dayByDate, daysPage, figuresPage, markDayRefused, readDayFiles, reconcileDay, reconcileDayContract, recordPayment } from '@radcore/lib-accounts';
import { moneyString } from '@radcore/lib-common';
import { defineJob, type Ctx, type FileStore, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { addInvoice, postInvoiceNow } from '@radcore/lib-sales';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { postedDelivery } from './delivered-fixture.ts';
import { freshDatabase } from './test-database.ts';

const adminUrl = process.env['TEST_DATABASE_ADMIN_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const DATE = '2026-11-15';
const KEYS = ['migration:write', 'reports:read', 'payments:read', 'payments:write', 'sales:read', 'sales:write', 'deliveries:write', 'invoices:write',
  'parties:write', 'parties:manage', 'items:write', 'locations:write', 'gst:write', 'cost:read'];

type Files = Record<'sales' | 'purchases' | 'daybook' | 'parties' | 'balances' | 'stock', string>;

it.runIf(process.env['CI'] && !adminUrl)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_ADMIN_URL is not set: in CI the daily compare tests must run, not skip');
});

describe.skipIf(!adminUrl)('the parallel month’s daily compare', { timeout: 120_000 }, () => {
  const own: { pool?: pg.Pool; su?: pg.Pool; db?: ReturnType<typeof createDatabase>; drop?: () => Promise<void>; userId?: string; files?: Files } = {};
  const made = <T>(x: T | undefined): T => {
    if (x === undefined) throw new Error('made in beforeAll');
    return x;
  };
  const me = (): Principal & { kind: 'user' } => ({ kind: 'user', userId: made(own.userId), permissions: KEYS });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>) => runInTransaction(made(own.db), WRITE, me(), randomUUID(), fn);

  const stored = new Map<string, string>();
  const store: FileStore = {
    readFile: async (key) => new TextEncoder().encode(stored.get(key) ?? ''),
    putFile: async () => { throw new Error('not used here'); },
    downloadUrl: async () => '', viewUrl: async () => '', releaseStaged: async () => undefined, deleteStaged: async () => undefined,
    verifyUpload: async () => ({ size: 0, contentType: '' }), presignUpload: async () => ({ key: '', url: '', fields: {} }),
  };
  const upload = async (text: string) => {
    const id = randomUUID();
    const key = `import/${id}`;
    stored.set(key, text);
    await made(own.su).query(`with p as (select set_config('app.principal', 'system:test', true)) insert into radcore.files (id, kind, store_key,
      filename, content_type, size, status) select $1, 'import', $2, 'day.csv', 'text/csv', $3, 'ready' from p`, [id, key, text.length]);
    return id;
  };
  /** Uploads the day's six files, compares, runs the job, and reads the day back. */
  const compare = async (files: Files) => {
    const ids = { sales: await upload(files.sales), purchases: await upload(files.purchases), daybook: await upload(files.daybook),
      parties: await upload(files.parties), balances: await upload(files.balances), stock: await upload(files.stock) };
    const sent: unknown[] = [];
    await run((ctx) => compareDayNow({ ...ctx, jobs: { send: async (_j: unknown, input: unknown) => { sent.push(input); } } }, { date: DATE, files: ids }));
    await defineJob(reconcileDayContract, reconcileDay, { before: readDayFiles, failed: markDayRefused }).handle({ input: sent[0], by: `user:${me().userId}` }, randomUUID(), {
      open: (principal, jobId, w, tx) => runInTransaction(made(own.db), tx ?? WRITE, principal, jobId, w, store),
      load: async () => me(), alert: async () => undefined, files: store,
    });
    return run(async (ctx) => ({ ...await dayByDate(ctx, { date: DATE }),
      figures: (await figuresPage(ctx, { date: DATE, filter: {}, limit: 100 })).items }));
  };

  // One invoice and one receipt in cash, and the exports Vyapar would give of the same day.
  beforeAll(async () => {
    const fresh = await freshDatabase(adminUrl ?? '');
    own.pool = new pg.Pool({ connectionString: fresh.appUrl, max: 3 });
    own.su = new pg.Pool({ connectionString: fresh.superUrl, max: 1 });
    for (const p of [own.pool, own.su]) p.on('error', (e: Error & { code?: string }) => { if (e.code !== '57P01') throw e; });
    own.db = createDatabase(own.pool);
    own.drop = fresh.drop;
    const su = own.su;
    const one = async <T extends pg.QueryResultRow>(q: string, params: unknown[] = []) => made((await su.query<T>(q, params)).rows[0]);
    own.userId = (await one<{ id: string }>(`with p as (select set_config('app.principal', 'system:test', true))
      insert into radcore.users (email, display_name, role) select 'compare@example.com', 'Accounts', 'accounts' from p returning id`)).id;
    await su.query(`with p as (select set_config('app.principal', 'system:test', true)) insert into radcore.company (legal_name, gstin,
      address_line1, city, pincode) select 'Made-up Scooters', '27AAPFU0939F1ZV', '1 MG Road', 'Pune', '411001' from p`);
    const at = await postedDelivery(run, su, DATE);
    const { id } = await run((ctx) => addInvoice(ctx, { partyId: at.partyId, businessDate: DATE, notes: null, shipTo: null,
      lines: [{ deliveryLineId: at.deliveryLineId, qty: '1' as never }] }));
    await run((ctx) => postInvoiceNow(ctx, { id }));
    const cash = await one<{ id: string; name: string }>("select id, name from radcore.accounts where system_key = 'cash'");
    await run((ctx) => recordPayment(ctx, { kind: 'receipt', partyId: at.partyId, businessDate: DATE, amount: moneyString().parse('1000.00'),
      tds: moneyString().parse('0.00'), accountId: cash.id } as never));
    const i = await one<{ number: string; party: string; taxable: string; cgst: string; sgst: string; igst: string; round_off: string; due: string }>(
      `select i.number, p.name party, i.taxable::text, i.cgst::text, i.sgst::text, i.igst::text, i.round_off::text, (i.total - 1000)::text due
       from radcore.invoices i join radcore.parties p on p.id = i.party_id where i.id = $1`, [id]);
    const stock = await one<{ value: string }>(`select coalesce(sum(debit - credit), 0)::text as value from radcore.journal_lines
      where account_control_kind = 'stock'`);
    own.files = {
      sales: `Type,Date,Number,Party,Taxable,CGST,SGST,IGST,Cess,Round Off,Total\nSale,15-11-2026,${i.number},${i.party},${i.taxable},${i.cgst},${i.sgst},${i.igst},0,${i.round_off},0`,
      purchases: 'Type,Date,Number,Party,Taxable,CGST,SGST,IGST,Cess',
      daybook: `Type,Date,Number,Party,Account,Amount\nPayment In,15-11-2026,,${i.party},${cash.name},1000`,
      parties: `Party,Receivable,Payable\n${i.party},${i.due},0`,
      balances: `Account,Balance\n${cash.name},1000`,
      stock: `Item,Quantity,Value\nScooter,1,${stock.value}`,
    };
  }, 120_000);
  afterAll(async () => {
    await own.pool?.end();
    await own.su?.end();
    await own.drop?.();
  }, 120_000);

  it('shows no difference when both hold the same day', async () => {
    const day = await compare(made(own.files));
    expect(day.problems).toEqual([]);
    expect(day.status).toBe('compared');
    expect([...day.figures, ...(day.stockValue === null ? [] : [day.stockValue])].filter((f) => f.needsReason || f.difference !== '0')).toEqual([]);
    expect(day.figures.find((f) => f.figure === 'sales.count')).toMatchObject({ vyapar: '1', radcore: '1' });
  });

  it('shows ₹100 more on one Vyapar invoice on its figure and its document, and a stock value gap as stock valuation', async () => {
    const files = made(own.files);
    const sales = files.sales.replace(/,(\d+)\.00,/, (_m, n: string) => `,${Number(n) + 100}.00,`);
    const day = await compare({ ...files, sales, stock: files.stock.replace(/,[\d.]+$/, ',1') });
    expect(day.figures.filter((f) => f.figure === 'sales.taxable')).toMatchObject([{ difference: '100', needsReason: true, reason: null }]);
    expect(day.figures.filter((f) => f.figure.startsWith('document.'))).toMatchObject([{ figure: 'document.sales', issue: 'amount', difference: '100' }]);
    expect(day.stockValue).toMatchObject({ reason: 'stock valuation', needsReason: true });
    const list = await run((ctx) => daysPage(ctx, { filter: {}, limit: 50 }));
    expect(list.items).toMatchObject([{ date: DATE, status: 'compared', differences: day.figures.filter((f) => f.needsReason).length + 1 }]);
    expect(day.differences).toBe(day.figures.filter((f) => f.needsReason).length + 1);
    const open = await run((ctx) => figuresPage(ctx, { date: DATE, filter: { unexplained: true }, limit: 1 }));
    expect([open.items.length, open.items[0]?.reason, open.next === null]).toEqual([1, null, false]);
    // Without cost:read the stock value, a cost, is masked, and no other row is.
    const blind = await runInTransaction(made(own.db), WRITE, { ...me(), permissions: ['reports:read'] }, randomUUID(),
      (ctx) => dayByDate(ctx, { date: DATE }));
    expect(blind.stockValue).toMatchObject({ vyapar: { masked: '••••••' }, radcore: { masked: '••••••' }, difference: { masked: '••••••' } });
  });

  it('refuses the day, listing the row, when an export holds another day’s', async () => {
    const files = made(own.files);
    const day = await compare({ ...files, daybook: files.daybook.replace('15-11-2026', '14-11-2026') });
    expect(day).toMatchObject({ status: 'refused', figures: [], problems: [{ file: 'daybook', row: 2, column: 'Date' }] });
  });
});
