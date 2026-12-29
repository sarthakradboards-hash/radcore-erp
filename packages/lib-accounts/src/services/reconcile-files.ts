// Vyapar's side of a day (RAD-167; GL-119): six exports, read by the import engine. Their real layout is unknown until
// a real file is rehearsed (M8-13), so every column name is here and nowhere else.
import { dec, formatDate, type Decimal } from '@radcore/lib-common';
import { amountCell, checkRows, dateCell, fromHeader, type RowError, type Table } from '@radcore/lib-platform';
import { z } from 'zod';
import { RECONCILIATION_FILES } from '../contract-reconciliation.ts';
import { addBalances, addTo, figuresOfDocs, HEADS, norm, type Doc, type Group, type Side } from '../rules/reconcile.ts';

export type FileKind = (typeof RECONCILIATION_FILES)[number];
export type FileProblem = RowError & { file: string };

const text = z.string().trim().max(200);
const named = text.min(1, 'This can’t be empty');
/** A money or quantity cell; blank is nothing. Stored to 3 places, so a finer one is refused, never rounded. */
const num = z.string().transform((c) => (c.trim() === '' ? '0' : c))
  .pipe(amountCell().refine((v) => !/\.\d{3}0*[1-9]/.test(v), 'Use at most 3 decimal places'));
const oneOf = <const T extends Record<string, unknown>>(types: T, message: string) =>
  z.string().transform(norm).pipe(z.enum(Object.keys(types) as [keyof T & string], { error: message }));

const SALES_TYPES = { sale: 'sales', 'sale return': 'sales_returns', cancelled: null } as const;
const PURCHASE_TYPES = { purchase: 'purchases', 'purchase return': 'purchase_returns', expense: 'expenses' } as const;
const DAY_TYPES = { 'payment in': 'receipts', 'payment out': 'payments' } as const;
const bill = { Date: dateCell(), Number: text, Party: text, Taxable: num, CGST: num, SGST: num, IGST: num, Cess: num };

const SCHEMAS = {
  sales: z.object({ Type: oneOf(SALES_TYPES, 'Write Sale, Sale Return or Cancelled'), ...bill, 'Round Off': num }),
  purchases: z.object({ Type: oneOf(PURCHASE_TYPES, 'Write Purchase, Purchase Return or Expense'), ...bill }),
  daybook: z.object({ Type: oneOf(DAY_TYPES, 'Write Payment In or Payment Out'), Date: dateCell(), Number: text, Party: text, Account: named, Amount: num }),
  parties: z.object({ Party: named, Receivable: num, Payable: num }),
  balances: z.object({ Account: named, Balance: num }),
  stock: z.object({ Item: named, Quantity: num, Value: num }),
} as const;

/** Each file's rows, or its problems. A dated row must be of `date`: the exports are that day's. */
function parse<K extends FileKind>(tables: Record<FileKind, Table>, kind: K, date: string, problems: FileProblem[]): z.output<(typeof SCHEMAS)[K]>[] {
  const schema = SCHEMAS[kind];
  const done = checkRows(fromHeader(tables[kind], Object.keys(schema.shape)), schema);
  problems.push(...done.errors.map((e) => ({ file: kind, ...e })));
  return done.rows.map(({ row, value }) => {
    if ('Date' in value && value.Date !== date) problems.push({ file: kind, row, column: 'Date', message: `This export is of ${formatDate(date)}` });
    return value as z.output<(typeof SCHEMAS)[K]>;
  });
}

const none = () => dec('0');
type Bill = { Date: string; Number: string; Party: string; Taxable: string } & Record<'CGST' | 'SGST' | 'IGST' | 'Cess', string>;
const billDoc = (group: Group, v: Bill): Doc => {
  const heads = { cgst: dec(v.CGST), sgst: dec(v.SGST), igst: dec(v.IGST), cess: dec(v.Cess) };
  const taxable = dec(v.Taxable);
  return { group, numbers: [v.Number], date: v.Date, party: v.Party, account: '', taxable, ...heads,
    amount: HEADS.reduce((s: Decimal, h) => s.plus(heads[h]), taxable) };
};

export function vyaparDay(tables: Record<FileKind, Table>, date: string): { side: Side; problems: FileProblem[] } {
  const problems: FileProblem[] = [];
  const sales = parse(tables, 'sales', date, problems);
  const docs: Doc[] = [
    ...sales.flatMap((v) => (v.Type === 'cancelled' ? [] : [billDoc(SALES_TYPES[v.Type], v)])),
    ...parse(tables, 'purchases', date, problems).map((v) => billDoc(PURCHASE_TYPES[v.Type], v)),
    ...parse(tables, 'daybook', date, problems).map((v): Doc => ({ group: DAY_TYPES[v.Type], numbers: [v.Number], date: v.Date, party: v.Party,
      account: v.Account, amount: dec(v.Amount), taxable: none(), cgst: none(), sgst: none(), igst: none(), cess: none() })),
  ];
  const figures = figuresOfDocs(docs, date);
  addTo(figures, 'sales.cancelled', '', dec(String(sales.filter((v) => v.Type === 'cancelled').length)));
  addTo(figures, 'round_off', '', sales.reduce((s: Decimal, v) => (v.Type === 'sale' ? s.plus(dec(v['Round Off'])) : s), none()));
  for (const f of ['stock.qty', 'stock.value']) addTo(figures, f, '', none());
  addBalances(figures, parse(tables, 'parties', date, problems).map((v) => [v.Party, dec(v.Receivable).minus(dec(v.Payable))] as const));
  for (const v of parse(tables, 'balances', date, problems)) addTo(figures, 'balance', v.Account, dec(v.Balance));
  for (const v of parse(tables, 'stock', date, problems)) {
    addTo(figures, 'stock.qty', '', dec(v.Quantity));
    addTo(figures, 'stock.qty', v.Item, dec(v.Quantity));
    addTo(figures, 'stock.value', '', dec(v.Value));
  }
  return { side: { docs, figures: [...figures.values()] }, problems };
}
