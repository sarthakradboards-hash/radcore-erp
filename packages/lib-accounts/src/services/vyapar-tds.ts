// Moving from Vyapar, the year's TDS so far (M5-17, RAD-166; ADR-009 §4, §14): one row per payee, section and date, with
// its base, rate and amount, so the yearly limits and the catch-up still hold. A row already paid to the government is
// marked deposited before the cut-over; any other is owed, and posts Dr Opening Balance Equity, Cr TDS Payable, dated
// the day before the cut-over. The column names are this file's own layout (Gate 0).
import { randomUUID } from 'node:crypto';
import { accountsTx, parties, tdsDeductions, tdsSections } from '@radcore/db/accounts';
import { addDays, dec, financialYear, roundMoney } from '@radcore/lib-common';
import { amountCell, AppError, dateCell, holdSeries, importOf, type Ctx, type ImportRow, type RowError } from '@radcore/lib-platform';
import { and, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { vyaparTdsContract } from '../contract-vyapar.ts';
import { CUT_OVER_DATE } from './cut-over.ts';
import { holdPeriod, JOURNAL_SERIES, postEntry } from './journal.ts';
import { refuseIfOpeningClosed } from './opening-close.ts';
import { optional } from './vyapar-parties.ts';

const paise = amountCell().refine((v) => /^[0-9]+(\.[0-9]{1,2})?$/.test(v), 'Write the amount to the paise, not below nothing');
const Row = z.object({
  'Party': z.string().trim().min(1, 'Name the party').max(200),
  'Section': z.string().trim().toUpperCase().min(1, 'Write the section’s code'),
  'Date': z.string().trim().pipe(dateCell()),
  'Base': z.string().trim().pipe(paise),
  'Rate': z.string().trim().pipe(amountCell().refine((v) => /^[0-9]{1,2}(\.[0-9]{1,6})?$/.test(v), 'Write the rate, such as 10')),
  'Amount': z.string().trim().pipe(paise),
  'Deposited': optional(z.string().toLowerCase().refine((v) => v === 'yes' || v === 'no', 'Write Yes or No')),
});
type Tds = z.output<typeof Row>;

/** The day before the cut-over, which every opening entry is dated; open() has refused a missing cut-over. */
const openingDay = (ctx: Ctx) => addDays(ctx.settings.get(CUT_OVER_DATE) ?? '', -1);

/** The payees and sections the sheet names. */
async function named(ctx: Ctx, rows: readonly ImportRow<Tds>[]) {
  const tx = accountsTx(ctx);
  const [names, codes] = [rows.map((r) => r.value['Party']), rows.map((r) => r.value['Section'])];
  return {
    parties: Map.groupBy(await tx.select({ id: parties.id, name: parties.name, pan: parties.pan }).from(parties)
      .where(and(inArray(parties.name, names), isNull(parties.systemKey))), (p) => p.name),
    sections: new Map((await tx.select({ id: tdsSections.id, code: tdsSections.code }).from(tdsSections).where(inArray(tdsSections.code, codes)))
      .map((s) => [s.code, s.id])),
  };
}

async function check(ctx: Ctx, rows: readonly ImportRow<Tds>[]): Promise<RowError[]> {
  const found = await named(ctx, rows);
  const day = openingDay(ctx);
  const year = financialYear(day);
  return rows.flatMap(({ row, value: v }) => {
    const out: RowError[] = [];
    const matches = found.parties.get(v['Party'])?.length ?? 0;
    if (matches !== 1) out.push({ row, column: 'Party', message: matches === 0 ? 'There’s no party with this name: import the parties first' : 'Two parties have this name' });
    if (!found.sections.has(v['Section'])) out.push({ row, column: 'Section', message: 'There’s no TDS section with this code' });
    if (v['Date'] < year.start || v['Date'] > day) out.push({ row, column: 'Date', message: `Write a date from ${year.start} to ${day}` });
    if (dec(v['Amount']).gt(v['Base'])) out.push({ row, column: 'Amount', message: 'More than its base' });
    return out;
  });
}

async function write(ctx: Ctx, rows: readonly ImportRow<Tds>[]): Promise<void> {
  const found = await named(ctx, rows);
  const day = openingDay(ctx);
  await holdSeries(ctx, [JOURNAL_SERIES]);
  for (const { value: v } of rows) {
    const id = randomUUID();
    const party = found.parties.get(v['Party'])?.[0];
    const before = v['Deposited'] === 'yes';
    const amount = roundMoney(v['Amount']);
    // The deduction is its own source: Vyapar's booking isn't a document here.
    await accountsTx(ctx).insert(tdsDeductions).values({ id, sourceTable: 'tds_deductions', sourceId: id, sourceLineId: id, partyId: party?.id ?? '',
      sectionId: found.sections.get(v['Section']) ?? '', financialYear: financialYear(v['Date']).start, businessDate: v['Date'], base: roundMoney(v['Base']),
      rate: v['Rate'], noPanRate: (party?.pan ?? null) === null, amount, depositedBeforeCutOver: before });
    if (!before && dec(amount).gt(0)) {
      await postEntry(ctx, { kind: 'opening', businessDate: day, source: { table: 'tds_deductions', id },
        lines: [{ account: { system: 'opening_equity' }, debit: amount }, { account: { system: 'tds_payable' }, credit: amount }] });
    }
  }
}

/** The TDS step, for the API's routes and the worker's import job. */
export const vyaparTds = importOf(vyaparTdsContract, Row, {
  after: 'accounts.vyapar-opening-balances', once: true, check, write,
  open: async (ctx) => {
    refuseIfOpeningClosed(ctx);
    if (ctx.settings.get(CUT_OVER_DATE) === null) throw new AppError('cut_over_not_set', 'Set the cut-over date in Settings first');
    await holdPeriod(ctx, openingDay(ctx));
  },
});
