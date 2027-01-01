// RAD-160 (M5-14; ADR-009 §13) on PostgreSQL 16, as the app login: each report's export, from its start
// route through lib-platform's export job to the CSV it uploads, shows what the report's screen shows. Ledgers and books
// open and close with their balances, statements end with their totals, a cell that would be a formula is escaped, and
// a cost or profit is the mask without cost:read.
// Each test reads its own accounts' rows, since other files post to the same books; whole-book totals are checked as
// equal sides.
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { openFinancialYear, postEntry, postManualJournal, reportExports, type JournalLine } from '@radcore/lib-accounts';
import { gstReportExports } from '@radcore/lib-gst';
import { purchasingReportExports } from '@radcore/lib-purchasing';
import type { Money } from '@radcore/lib-common';
import { defineExport, defineExportJob, exportStatus, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { stockReportExports } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FileStore } from '../packages/lib-platform/src/files/store.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const READ = { readOnly: true, isolation: 'read committed' } as const;
const tag = () => randomBytes(6).toString('hex');
const m = (s: string) => s as Money;
const dr = (id: string, amount: string): JournalLine => ({ account: { id }, debit: m(amount) });
const cr = (id: string, amount: string): JournalLine => ({ account: { id }, credit: m(amount) });

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the report export tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('the accounts reports’ exports', { timeout: 60_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const all = [...reportExports, ...stockReportExports, ...gstReportExports, ...purchasingReportExports];
  const starts = new Map(defineExport(all).map((r, i) => [all[i]?.kind ?? '', r]));
  const job = defineExportJob(all);
  // The same job reading a row a page, so a ledger's opening and closing rows are seen across pages (auditor-2 on #539).
  const paged = defineExportJob(all, { page: 1 });
  const uploaded = new Map<string, string>();
  const files: FileStore = {
    putFile: async (_kind, path) => {
      const key = `export/${randomUUID()}`;
      uploaded.set(key, await readFile(path, 'utf8'));
      return { key, size: 1 };
    },
    readFile: async () => { throw new Error('not used here'); },
    downloadUrl: async (key) => `https://files.test/${key}`, viewUrl: async (key) => `https://files.test/${key}`,
    releaseStaged: async () => undefined, deleteStaged: async () => undefined, verifyUpload: async () => ({ size: 0, contentType: '' }), presignUpload: async () => ({ key: '', url: '', fields: {} }),
  };
  const q = async (text: string, values: unknown[] = []) => (await su.query<{ id: string }>(
    `with p as (select set_config('app.principal', 'system:test', true)) ${text}`, values)).rows[0]?.id ?? '';
  const as = <R>(p: Principal, fn: (ctx: Ctx) => Promise<R>) => runInTransaction(db, WRITE, p, randomUUID(), fn, files);
  const own = new Map<string, string>();
  const id = (k: string) => own.get(k) ?? '';

  beforeAll(async () => {
    const clerk: Principal = { kind: 'user', userId: randomUUID(), permissions: [] };
    await as(clerk, (ctx) => openFinancialYear(ctx, '2026-11-01'));
    for (const type of ['asset', 'income', 'expense']) {
      own.set(type, await q(`insert into radcore.accounts (name, type) select $1, $2 from p returning id`, [`Export ${type} ${tag()}`, type]));
    }
    own.set('bank', await q(`insert into radcore.accounts (name, type, parent_id) select $1, 'asset', a.id from radcore.accounts a, p
      where a.system_key = 'bank' returning id`, [`Export bank ${tag()}`]));
    // A party whose name a spreadsheet would run as a formula.
    own.set('party', await q(`insert into radcore.parties (name, customer, supplier, state_code) select $1, true, false, '27' from p returning id`,
      [`=1+1 ${tag()}`]));
    const post = (businessDate: string, lines: JournalLine[]) => as(clerk, (ctx) => postManualJournal(ctx, { businessDate, reason: 'Export test', lines }));
    // 1,000.00 earned on 10 Nov, 300.00 spent on 12 Nov, 400.00 banked from the income on 14 Nov.
    await post('2026-11-10', [dr(id('asset'), '1000.00'), cr(id('income'), '1000.00')]);
    await post('2026-11-12', [dr(id('expense'), '300.00'), cr(id('asset'), '300.00')]);
    await post('2026-11-14', [dr(id('bank'), '400.00'), cr(id('income'), '400.00')]);
    // The party owes 250.00, brought in on 16 Nov.
    await as(clerk, (ctx) => postEntry(ctx, { kind: 'opening', businessDate: '2026-11-16', source: { table: 'files', id: randomUUID() },
      lines: [{ account: { system: 'debtors' }, partyId: id('party'), debit: m('250.00') }, cr(id('income'), '250.00')] }));
    // A made-up bill (its source an id no table holds) on 17 Feb 2027, a day no other file posts: sales of 1,000.00 at a
    // cost of 600.00, the cost's other side the file's own asset.
    own.set('buyer', await q(`insert into radcore.parties (name, customer, supplier, state_code) select $1, true, false, '27' from p returning id`,
      [`Export buyer ${tag()}`]));
    const sys = (system: string, side: 'debit' | 'credit', amount: string): JournalLine => ({ account: { system }, [side]: m(amount) });
    await as(clerk, (ctx) => postEntry(ctx, { kind: 'invoice', businessDate: '2027-02-17', source: { table: 'invoices', id: randomUUID() },
      lines: [{ account: { system: 'debtors' }, partyId: id('buyer'), debit: m('1000.00') }, sys('sales', 'credit', '1000.00'),
        sys('cogs', 'debit', '600.00'), cr(id('asset'), '600.00')] }));
  });

  // A reader of reports, as a real user row: one export queued at a time is per person, so each export has its own.
  const reader = async (permissions = ['reports:read', 'session:read']): Promise<Principal & { kind: 'user' }> => {
    const userId = await q(`insert into radcore.users (email, display_name, role) select $1, 'Reader', 'accounts' from p returning id`,
      [`reader.${randomUUID()}@example.com`]);
    return { kind: 'user', userId, permissions };
  };
  /** The export's CSV lines, started through its route and run by the job as the worker would. */
  async function exported(kind: string, filter: unknown, permissions?: string[], by = job): Promise<string[]> {
    const me = await reader(permissions);
    const start = starts.get(kind);
    const { exportId } = await as(me, async (ctx) => (await start?.service(ctx, { filter }, { before: undefined })) as { exportId: string });
    await by.handle({ input: { exportId, kind }, by: `user:${me.userId}` }, randomUUID(), {
      open: (principal, jobId, work, tx) => runInTransaction(db, tx ?? WRITE, principal, jobId, work, files),
      load: async () => me, alert: async () => undefined, files,
    });
    const done = await runInTransaction(db, READ, me, randomUUID(), (ctx) => exportStatus(ctx, { id: exportId }));
    expect(done.status).toBe('ready');
    const key = (await su.query<{ k: string }>('select store_key k from radcore.exports where id = $1', [exportId])).rows[0]?.k ?? '';
    return (uploaded.get(key) ?? '').replace(/^﻿/, '').trimEnd().split('\n');
  }
  const name = async (accountId: string) => (await su.query<{ n: string }>('select name n from radcore.accounts where id = $1', [accountId])).rows[0]?.n ?? '';
  const sides = (line: string | undefined) => line?.split(',').slice(-2);

  it('writes an account’s ledger with its opening balance, each line’s running balance, and its closing balance', async () => {
    const lines = await exported('accounts.ledger', { accountId: id('asset'), from: '2026-11-01', to: '2026-11-30' });
    const account = await name(id('asset'));
    expect(lines[0]).toBe('Date,Entry,Kind,Account,Party,Debit,Credit,Balance');
    expect(lines[1]).toBe('2026-11-01,Opening balance,,,,,,0.00');
    expect(lines.slice(2, 4).map((l) => l.replace(/^(\S+?),[^,]+,/, '$1,#,'))).toEqual([
      `2026-11-10,#,manual,${account},,1000.00,0.00,1000.00`, `2026-11-12,#,manual,${account},,0.00,300.00,700.00`]);
    expect(lines.slice(4)).toEqual(['2026-11-30,Closing balance,,,,1000.00,300.00,700.00']);
  });

  it('writes the same ledgers, books and statements a row a page: one opening row first and one closing row last', async () => {
    const filters: [string, unknown][] = [['accounts.ledger', { accountId: id('asset'), from: '2026-11-01', to: '2026-11-30' }],
      ['accounts.cash-book', { accountId: id('bank'), from: '2026-11-01', to: '2026-11-30' }],
      ['accounts.day-book', { from: '2026-11-12', to: '2026-11-12' }], ['accounts.profit-by-bill', { from: '2027-02-17', to: '2027-02-17' }]];
    for (const [kind, filter] of filters) {
      const [whole, onePerPage] = [await exported(kind, filter), await exported(kind, filter, undefined, paged)];
      expect(onePerPage, kind).toEqual(whole);
    }
    const ledger = await exported('accounts.ledger', filters[0]?.[1], undefined, paged);
    expect(ledger.filter((l) => l.includes(',Opening balance,'))).toHaveLength(1);
    expect(ledger.filter((l) => l.includes(',Closing balance,'))).toEqual([ledger.at(-1)]);
  });

  it('writes a party’s ledger with the party’s name, escaped where it would be a formula', async () => {
    const lines = await exported('accounts.party-ledger', { partyId: id('party'), from: '2026-11-01', to: '2026-11-30' });
    const party = (await su.query<{ n: string }>('select name n from radcore.parties where id = $1', [id('party')])).rows[0]?.n ?? '';
    expect(lines).toHaveLength(4);
    expect(lines[2]).toMatch(new RegExp(`^2026-11-16,[^,]+,opening,Debtors,'${party.replace('+', '\\+')},250\\.00,0\\.00,250\\.00$`));
    expect(lines[3]).toBe('2026-11-30,Closing balance,,,,250.00,0.00,250.00');
  });

  it('writes a bank book with each line’s other side', async () => {
    const lines = await exported('accounts.cash-book', { accountId: id('bank'), from: '2026-11-01', to: '2026-11-30' });
    expect(lines[0]).toBe('Date,Entry,Kind,Other side,Debit,Credit,Balance');
    expect(lines[2]).toMatch(new RegExp(`^2026-11-14,[^,]+,manual,${await name(id('income'))},400\\.00,0\\.00,400\\.00$`));
    expect(lines.at(-1)).toBe('2026-11-30,Closing balance,,,400.00,0.00,400.00');
  });

  it('writes the day book a row per line, ending with the range’s totals, debits equal to credits', async () => {
    const lines = await exported('accounts.day-book', { from: '2026-11-12', to: '2026-11-12' });
    expect(lines[0]).toBe('Date,Entry,Kind,Account,Party,Debit,Credit');
    const expense = await name(id('expense'));
    expect(lines.filter((l) => l.includes(`,${expense},`)).map((l) => l.replace(/^(\S+?),[^,]+,/, '$1,#,')))
      .toEqual([`2026-11-12,#,manual,${expense},,300.00,0.00`]);
    const total = lines.at(-1) ?? '';
    expect(total.startsWith(',Total,')).toBe(true);
    expect(sides(total)?.[0]).toBe(sides(total)?.[1]);
  });

  it('writes the trial balance, profit and loss and balance sheet with each own account, then their totals', async () => {
    const [asset, income, expense] = [await name(id('asset')), await name(id('income')), await name(id('expense'))];
    const tb = await exported('accounts.trial-balance', { asAt: '2026-11-30' });
    expect(tb[0]).toBe('Code,Account,Type,Debit,Credit');
    expect(tb).toContain(`,${asset},asset,700.00,0.00`);
    expect(tb).toContain(`,${income},income,0.00,1650.00`);
    expect(tb.at(-1)?.startsWith(',Total,,')).toBe(true);
    expect(sides(tb.at(-1))?.[0]).toBe(sides(tb.at(-1))?.[1]);
    const pl = await exported('accounts.profit-and-loss', { from: '2026-11-01', to: '2026-11-30' });
    expect(pl[0]).toBe('Section,Code,Account,Amount');
    expect(pl).toEqual(expect.arrayContaining([`Income,,${income},1650.00`, `Expenses,,${expense},300.00`]));
    expect(pl.at(-1)).toMatch(/^Profit,,Profit,-?\d+\.\d{2}$/);
    const bs = await exported('accounts.balance-sheet', { asAt: '2026-11-30' });
    expect(bs).toContain(`Assets,,${asset},700.00`);
    expect(bs.at(-1)).toMatch(/^Equity,,Profit not yet closed,-?\d+\.\d{2}$/);
  });

  it('refuses a filter whose dates are the wrong way round at the start', () => {
    for (const kind of ['accounts.day-book', 'accounts.profit-and-loss']) {
      expect(starts.get(kind)?.contract.input.safeParse({ filter: { from: '2026-11-30', to: '2026-11-01' } }).success).toBe(false);
    }
  });

  it('writes the ageing a party a row, then the side’s totals', async () => {
    const party = (await su.query<{ n: string }>('select name n from radcore.parties where id = $1', [id('party')])).rows[0]?.n ?? '';
    const lines = await exported('accounts.ageing', { side: 'receivable' });
    expect(lines[0]).toBe('Party,Balance,Not due,1-30 days,31-60 days,61-90 days,Over 90 days,Not on a bill');
    expect(lines).toContain(`'${party},250.00,0.00,0.00,0.00,0.00,0.00,250.00`);
    expect(lines.at(-1)?.startsWith('Total,')).toBe(true);
  });

  it('writes a bill’s and a customer’s cost and profit as the mask without cost:read, and as figures with it', async () => {
    const buyer = (await su.query<{ n: string }>('select name n from radcore.parties where id = $1', [id('buyer')])).rows[0]?.n ?? '';
    const range = { from: '2027-02-17', to: '2027-02-17' };
    const masked = await exported('accounts.profit-by-bill', range);
    expect(masked[0]).toBe('Date,Document,Number,Customer,Sales,Cost,Profit');
    expect(masked).toContain(`2027-02-17,Invoice,,${buyer},1000.00,••••••,••••••`);
    expect(masked.at(-1)).toBe(',Total,,,1000.00,••••••,••••••');
    const shown = await exported('accounts.profit-by-customer', range, ['reports:read', 'session:read', 'cost:read']);
    expect(shown).toEqual(['Customer,Sales,Cost,Profit', `${buyer},1000.00,600.00,400.00`, 'Total,1000.00,600.00,400.00']);
  });

  it('writes stock valuation’s total value as the mask without cost:read, and the HSN summary’s totals', async () => {
    const none = { search: `nothing-${tag()}` };
    expect(await exported('stock.stock-valuation', none)).toEqual(['SKU,Item,Place,Unit,Quantity,Rate,Value', ',Total,,,,,••••••']);
    expect((await exported('stock.stock-valuation', none, ['reports:read', 'session:read', 'cost:read'])).at(-1)).toBe(',Total,,,,,0.00');
    expect(await exported('gst.hsn-summary', { from: '2027-03-30', to: '2027-03-30' }))
      .toEqual(['Part,HSN,UQC,Rate,Quantity,Taxable,IGST,CGST,SGST,Cess', 'Total,,,,,0.00,0.00,0.00,0.00,0.00']);
    const noBills = { from: '2027-03-30', to: '2027-03-30' };
    expect((await exported('purchasing.purchase-register', noBills)).at(-1)).toBe(',Total,,,,,,••••••,••••••,••••••,••••••,••••••,••••••,••••••');
  });
});
