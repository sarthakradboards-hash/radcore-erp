// Moving from Vyapar, the year's TDS so far (M5-17, RAD-166; ADR-009 §4, §14): one row per payee, section and date, with
// its base, rate and amount, so the yearly limits and the catch-up still hold. A row already paid to the government is
// marked deposited before the cut-over; any other is owed, and posts Dr Opening Balance Equity, Cr TDS Payable, dated
// the day before the cut-over. The column names are this file's own layout (Gate 0).
import { randomUUID } from 'node:crypto';
import { accountsTx, tdsDeductions, tdsSections } from '@radcore/db/accounts';
import { addDays, dec, financialYear, formatDate, roundMoney, sum } from '@radcore/lib-common';
import { amountCell, AppError, dateCell, holdSeries, importCommitted, importOf, type Ctx, type ImportRow, type RowError } from '@radcore/lib-platform';
import { inArray } from 'drizzle-orm';
import { z } from 'zod';
import { vyaparTdsContract } from '../contract-vyapar.ts';
import { CUT_OVER_DATE } from './cut-over.ts';
import { holdPeriod, JOURNAL_SERIES, postEntry } from './journal.ts';
import { refuseIfOpeningClosed } from './opening-close.ts';
import { payeeRefusal } from './tds-booking.ts';
import { partiesNamed } from './vyapar-open-documents.ts';
import { optional } from './vyapar-parties.ts';

const paise = amountCell().refine((v) => /^[0-9]+(\.[0-9]{1,2})?$/.test(v), 'Write the amount to the paise, not below nothing');
const Row = z.object({
  'Party': z.string().trim().min(1, 'Name the party').max(200),
  'Section': z.string().trim().toUpperCase().min(1, 'Write the section’s code'),
  'Date': z.string().trim().pipe(dateCell()),
  'Base': z.string().trim().pipe(paise),
  'Rate': z.string().trim().pipe(amountCell().refine((v) => /^[0-9]{1,2}(\.[0-9]{1,6})?$/.test(v), 'Write the rate, such as 10')
    // The catch-up charges each earlier booking at the rate its row holds (ADR-009 §4).
    .refine((v) => /[1-9]/.test(v), 'Write the section’s rate, even when nothing was deducted')),
  'Amount': z.string().trim().pipe(paise),
  'Deposited': optional(z.string().toLowerCase().refine((v) => v === 'yes' || v === 'no', 'Write Yes or No')),
});
type Tds = z.output<typeof Row>;

/** The day before the cut-over, which every opening entry is dated; open() has refused a missing cut-over. */
const openingDay = (ctx: Ctx) => addDays(ctx.settings.get(CUT_OVER_DATE) ?? '', -1);

/** The payees and sections the sheet names. */
async function named(ctx: Ctx, rows: readonly ImportRow<Tds>[]) {
  const [names, codes] = [rows.map((r) => r.value['Party']), rows.map((r) => r.value['Section'])];
  return {
    parties: await partiesNamed(ctx, names),
    sections: new Map((await accountsTx(ctx).select({ id: tdsSections.id, code: tdsSections.code, payee: tdsSections.payee }).from(tdsSections)
      .where(inArray(tdsSections.code, codes))).map((s) => [s.code, s])),
  };
}

async function check(ctx: Ctx, rows: readonly ImportRow<Tds>[]): Promise<RowError[]> {
  const found = await named(ctx, rows);
  const day = openingDay(ctx);
  const year = financialYear(day);
  const wrong = rows.flatMap(({ row, value: v }) => {
    const out: RowError[] = [];
    const matches = found.parties.get(v['Party']) ?? [];
    const [party] = matches;
    const section = found.sections.get(v['Section']);
    if (matches.length !== 1) out.push({ row, column: 'Party', message: matches.length === 0 ? 'There’s no party with this name: import the parties first' : 'Two parties have this name' });
    else if (party?.supplier !== true) out.push({ row, column: 'Party', message: 'This party isn’t a supplier' });
    const mismatch = section === undefined || matches.length !== 1 ? null : payeeRefusal(party?.pan ?? null, section.payee);
    if (section === undefined) out.push({ row, column: 'Section', message: 'There’s no TDS section with this code' });
    else if (mismatch !== null) out.push({ row, column: 'Section', message: mismatch });
    if (v['Date'] < year.start || v['Date'] > day) out.push({ row, column: 'Date', message: `Write a date from ${formatDate(year.start)} to ${formatDate(day)}` });
    if (dec(v['Amount']).gt(v['Base'])) out.push({ row, column: 'Amount', message: 'More than its base' });
    // Blank would post it as owed, and tax Vyapar already paid could be paid again.
    if (dec(v['Amount']).gt(0) && v['Deposited'] === null) out.push({ row, column: 'Deposited', message: 'Write Yes or No: has this been paid to the government?' });
    return out;
  });
  return wrong.length > 0 ? wrong : tooMuch(rows);
}

/** A row may hold more than its own base at its rate, having caught up earlier ones, but a payee's total for a section
 * can't pass what all its rows' bases come to at their rates, give or take each deduction's rounding to the rupee. */
function tooMuch(rows: readonly ImportRow<Tds>[]): RowError[] {
  return [...Map.groupBy(rows, ({ value: v }) => [v['Party'], v['Section']].join('\n')).values()].flatMap((own) => {
    const deducted = own.filter((r) => dec(r.value['Amount']).gt(0));
    const total = sum(deducted.map((r) => r.value['Amount']));
    const due = sum(own.map((r) => dec(r.value['Base']).times(r.value['Rate']).div(100).toFixed(2)));
    const last = deducted.at(-1);
    return last === undefined || total.minus(due).lt(deducted.length) ? []
      : [{ row: last.row, column: 'Amount', message: `This payee’s deductions under the section come to ${roundMoney(total)}, more than the ${roundMoney(due)} its bases allow` }];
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
      sectionId: found.sections.get(v['Section'])?.id ?? '', financialYear: financialYear(v['Date']).start, businessDate: v['Date'], base: roundMoney(v['Base']),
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
    // Once only, so another file is refused at its check, before anyone is told its rows are ready.
    if (await importCommitted(ctx, vyaparTdsContract.step)) {
      throw new AppError('import_committed', 'The TDS so far is imported already. This can be done only once');
    }
    if (ctx.settings.get(CUT_OVER_DATE) === null) throw new AppError('cut_over_not_set', 'Set the cut-over date in Settings first');
    await holdPeriod(ctx, openingDay(ctx));
  },
});
