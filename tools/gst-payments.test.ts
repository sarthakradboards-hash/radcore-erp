// RAD-164 PR 1 (M5-07; ADR-010 §8, §13) on PostgreSQL 16: GST paid into the portal from a bank account posts Dr GST
// Cash Ledger, Cr the bank (gst_payment), by head on the payment; never from cash, never one CPIN twice; listed newest
// first through its contract.
import { randomBytes, randomUUID } from 'node:crypto';
import { gstPaymentsPage, journalEntryById, journalPage, openFinancialYear, payGst } from '@radcore/lib-accounts';
import { listGstPayments, recordGstPayment } from '@radcore/lib-accounts/contract';
import { AppError, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const staff: Principal = { kind: 'user', userId: randomUUID(), permissions: ['payments:write', 'payments:read', 'journal:read'] };
const DATE = '2026-11-20';
const cpin = () => String(randomBytes(8).readBigUInt64BE() % 10n ** 14n).padStart(14, '0');

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the GST payment tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('GST payments', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const run = <T>(fn: (ctx: Ctx) => Promise<T>) => runInTransaction(db, WRITE, staff, randomUUID(), fn);
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code
    : (e as { cause?: { constraint?: string } }).cause?.constraint ?? String(e)));
  const systemAccount = async (key: string) => (await su.query<{ id: string }>('select id from radcore.accounts where system_key = $1', [key])).rows[0]?.id ?? '';
  const pay = async (o: { account: string; cpin?: string; igst?: string; cgst?: string; sgst?: string }) => {
    await run((ctx) => openFinancialYear(ctx, DATE));
    return run((ctx) => payGst(ctx, recordGstPayment.input.parse({ businessDate: DATE, cpin: o.cpin ?? cpin(), cin: null, accountId: o.account,
      igst: o.igst ?? '0', cgst: o.cgst ?? '0', sgst: o.sgst ?? '0', cess: '0' })));
  };

  it('posts Dr GST Cash Ledger, Cr Bank for F30’s cash (CGST 2,000.00, SGST 5,000.00), numbered GP, and lists it', async () => {
    const { id, number } = await pay({ account: await systemAccount('bank'), cgst: '2000', sgst: '5000' });
    expect(number).toMatch(/^GP\//);
    const lines = await run(async (ctx) => {
      const page = await journalPage(ctx, { limit: 100, filter: { from: DATE, to: DATE, kind: 'gst_payment' } });
      return (await journalEntryById(ctx, { id: page.items.find((e) => e.source.id === id)?.id ?? '' })).lines.map((l) => `${l.account.name} ${l.debit} ${l.credit}`).sort();
    });
    expect(lines).toEqual(['Bank 0.00 7000.00', 'GST Cash Ledger 7000.00 0.00']);
    const listed = listGstPayments.output.parse(await run((ctx) => gstPaymentsPage(ctx, listGstPayments.input.parse({ filter: {}, limit: 100 }))));
    expect(listed.items.find((p) => p.id === id)).toMatchObject({ number, igst: '0.00', cgst: '2000.00', sgst: '5000.00', amount: '7000.00' });
  });

  it('refuses paying from cash, a CPIN twice, and a payment of nothing', async () => {
    expect(await code(pay({ account: await systemAccount('cash'), igst: '100' }))).toBe('not_bank_account');
    const once = cpin();
    expect(await code(pay({ account: await systemAccount('bank'), cpin: once, igst: '100' }))).toBe('ok');
    expect(await code(pay({ account: await systemAccount('bank'), cpin: once, igst: '100' }))).toBe('ux_gst_payments_cpin');
    expect(recordGstPayment.input.safeParse({ businessDate: DATE, cpin: cpin(), cin: null, accountId: randomUUID(), igst: '0', cgst: '0', sgst: '0',
      cess: '0' }).success).toBe(false);
  });
});
