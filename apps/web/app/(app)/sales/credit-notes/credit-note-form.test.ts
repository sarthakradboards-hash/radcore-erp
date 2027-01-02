import { expect, it } from 'vitest';
import { createCreditNote } from '@radcore/lib-sales/contract';
import { creditSchema, NEW_CREDIT, lineIssues, openingCreditSchema, openingLeft, openingLines, returnAll, wholeRefund } from './credit-values.ts';
import { CREDIT_MESSAGES, OPENING_CREDIT_MESSAGES } from './shared.tsx';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const base = { invoiceId: id(1), kind: 'value', businessDate: '2026-11-20', reason: 'Returned unused', locationId: '', refund: { amount: '', accountId: '' } };
const line = (over: object) => ({ invoiceLineId: id(2), itemId: id(3), label: 'Fan (FAN-1200)', invoiced: '1850.50', taxable: '100.00', qty: '', pick: {}, serials: [] as string[], conditions: [] as { serialNo: string; condition: string }[], ...over });

it('credits the lines that have a taxable value, leaves the empty ones out, and writes a value credit with no place or refund', () => {
  const out = creditSchema.parse({ ...base, lines: [line({}), line({ invoiceLineId: id(4), taxable: '' })] });
  expect(out).toEqual({ invoiceId: id(1), kind: 'value', businessDate: '2026-11-20', locationId: null, reason: 'Returned unused', refund: null,
    lines: [{ invoiceLineId: id(2), taxable: '100.00' }] });
});

it('puts a refusal of the nth sent line back on its own line, past the empty ones left out', () => {
  const at = (path: (string | number)[]) => ({ path, code: 'exceeds_invoice', message: 'Only 1 is left on the invoice line' });
  const values = (lines: object[], kind = 'value') => ({ ...base, kind, lines: lines.map((l) => line(l)) }) as never;
  expect(lineIssues([at(['lines', 0, 'taxable']), at(['refund', 'amount'])], values([{ taxable: '' }, {}])).map((i) => i.path))
    .toEqual([['lines', 1, 'taxable'], ['refund', 'amount']]);
  expect(lineIssues([at(['lines', 0, 'qty'])], values([{ taxable: '' }, { taxable: '', qty: '2' }], 'goods'))[0]?.path).toEqual(['lines', 1, 'qty']);
});

it('says nothing was typed on the first line’s own box, which the form can focus', () => {
  const none = { ...base, locationId: id(9), lines: [line({ taxable: '' })] };
  expect([creditSchema.safeParse(none), openingCreditSchema.safeParse(none), creditSchema.safeParse({ ...none, kind: 'goods' })]
    .map((r) => r.error?.issues.map((i) => i.path))).toEqual([[['lines', 0, 'taxable']], [['lines', 0, 'taxable']], [['lines', 0, 'qty']]]);
});

it('says there are no lines once, on the invoice chooser’s name, before any are added and after all are removed', () => {
  for (const invoiceId of ['', id(1)]) {
    expect(creditSchema.safeParse({ ...base, invoiceId, lines: [] }).error?.issues.map((i) => [i.path, i.message]))
      .toEqual([[['lines'], 'No lines yet. Choose an invoice and add its lines.']]);
  }
});

it('words a refused line of a Vyapar note without speaking of deliveries', () => {
  expect(OPENING_CREDIT_MESSAGES['not_on_source']).toMatch(/Vyapar invoice/);
});

it('needs at least one credited line, an invoice and a reason, and an amount that is money', () => {
  expect(creditSchema.safeParse({ ...base, lines: [line({ taxable: '' })] }).success).toBe(false);
  expect(creditSchema.safeParse({ ...base, invoiceId: '', lines: [line({})] }).success).toBe(false);
  expect(creditSchema.safeParse({ ...base, reason: '', lines: [line({})] }).success).toBe(false);
  expect(creditSchema.safeParse({ ...base, lines: [line({ taxable: 'ten' })] }).success).toBe(false);
});

it('takes a counter refund with both its amount and its account, or neither', () => {
  const both = creditSchema.parse({ ...base, refund: { amount: '50.00', accountId: id(9) }, lines: [line({})] });
  expect(both.refund).toEqual({ amount: '50.00', accountId: id(9) });
  expect(creditSchema.safeParse({ ...base, refund: { amount: '50.00', accountId: '' }, lines: [line({})] }).success).toBe(false);
  expect(creditSchema.safeParse({ ...base, refund: { amount: '', accountId: id(9) }, lines: [line({})] }).success).toBe(false);
  // The issue is at refund.amount / refund.accountId, where the server's own refusals land too (exceeds_credit, not_money_account).
  const missing = creditSchema.safeParse({ ...base, refund: { amount: '50.00', accountId: '' }, lines: [line({})] });
  expect(missing.success ? [] : missing.error.issues.map((i) => i.path.join('.'))).toEqual(['refund.accountId']);
});

const goods = { ...base, kind: 'goods', locationId: id(8) };

it('writes goods back to a place: the quantity, the batches with a null one for batch unknown, and the serials when there are any', () => {
  const out = creditSchema.parse({ ...goods, lines: [
    line({ taxable: '', qty: '3', pick: { [id(5)]: '2', unknown: '1', [id(6)]: '' } }),
    line({ invoiceLineId: id(4), taxable: '', qty: '2', pick: { [id(7)]: '2' }, serials: ['SN-1', 'SN-2'],
      conditions: [{ serialNo: 'SN-1', condition: 'used' }, { serialNo: 'SN-2', condition: 'damaged' }] }),
    line({ invoiceLineId: id(9), taxable: '', qty: '' }),
  ] });
  expect(out.kind).toBe('goods');
  expect(out.locationId).toBe(id(8));
  expect(out.lines).toEqual([
    { invoiceLineId: id(2), qty: '3', batches: [{ batchId: id(5), qty: '2' }, { batchId: null, qty: '1' }] },
    { invoiceLineId: id(4), qty: '2', batches: [{ batchId: id(7), qty: '2' }], serials: ['SN-1', 'SN-2'],
      conditions: [{ serialNo: 'SN-1', condition: 'used' }, { serialNo: 'SN-2', condition: 'damaged' }] },
  ]);
});

it('needs a place for goods back, and a batch for each line that comes back, refused on the quantity box', () => {
  expect(creditSchema.safeParse({ ...goods, locationId: '', lines: [line({ taxable: '', qty: '1', pick: { [id(5)]: '1' } })] }).success).toBe(false);
  const none = creditSchema.safeParse({ ...goods, lines: [line({ taxable: '', qty: '1', pick: {} })] });
  expect(none.success).toBe(false);
  expect(!none.success && none.error.issues.some((i) => i.path.join('.') === 'lines.0.qty')).toBe(true);
  expect(creditSchema.safeParse({ ...goods, lines: [line({ taxable: '', qty: '' })] }).success).toBe(false);
});

it('refuses batches that do not add up to the quantity, on the quantity box', () => {
  const goods = (qty: string, pick: Record<string, string>) => creditSchema.safeParse({ ...base, kind: 'goods', locationId: id(8), lines: [line({ taxable: '', qty, pick })] });
  expect(goods('2', { [id(5)]: '2' }).success).toBe(true);
  const bad = goods('3', { [id(5)]: '2' });
  expect(bad.success ? [] : bad.error.issues.map((i) => i.path.join('.'))).toEqual(['lines.0.qty']);
});

it('writes an opening invoice’s note by value: each credited line with its item, the empty ones left out', () => {
  const out = openingCreditSchema.parse({ ...base, lines: [line({}), line({ invoiceLineId: id(4), itemId: '', taxable: '' })] });
  expect(out).toEqual({ openingInvoiceId: id(1), kind: 'value', businessDate: '2026-11-20', locationId: null, reason: 'Returned unused', refund: null,
    lines: [{ openingInvoiceLineId: id(2), itemId: id(3), taxable: '100.00' }] });
  // What the server takes.
  expect(createCreditNote.input.safeParse(out).success).toBe(true);
  const unpicked = openingCreditSchema.safeParse({ ...base, lines: [line({ itemId: '' })] });
  expect(unpicked.success ? [] : unpicked.error.issues.map((i) => i.path.join('.'))).toEqual(['lines.0.itemId']);
  expect(openingCreditSchema.safeParse({ ...base, lines: [line({ taxable: '' })] }).success).toBe(false);
});

it('starts an opening invoice’s note from the lines with something left, and none for a bill', () => {
  const row = (n: number, taxable: string, tax = '90.00') => ({ id: id(n), gstRate: '18', taxable: '1000.00', tax: '180.00', left: { taxable, tax } });
  const doc = { type: 'invoice' as const, lines: [row(5, '500.00'), row(6, '0.00'),
    // An odd-paisa line fully credited can leave a paisa of tax: nothing to write a note for.
    row(7, '0.00', '0.01')] };
  expect(openingLeft(doc as never).map((l) => l.id)).toEqual([id(5)]);
  expect(openingLines(doc as never)).toMatchObject([{ invoiceLineId: id(5), itemId: '', taxable: '' }]);
  expect(openingLeft({ ...doc, type: 'bill' } as never)).toEqual([]);
});

it('refuses a line for nothing, by value or by quantity', () => {
  const sent = (kind: string, lines: object[]) => createCreditNote.input.safeParse({ invoiceId: id(1), kind, businessDate: '2026-11-20',
    reason: 'Returned', locationId: kind === 'goods' ? id(9) : null, refund: null, lines }).error?.issues.map((i) => i.path);
  expect(sent('value', [{ invoiceLineId: id(2), taxable: '0.00' }])).toEqual([['lines', 0, 'taxable']]);
  expect(sent('goods', [{ invoiceLineId: id(2), qty: '0', batches: [] }])).toEqual([['lines', 0, 'qty']]);
  expect(sent('value', [{ invoiceLineId: id(2), taxable: '0.01' }])).toBeUndefined();
});

it('words every refusal a new credit note declares that isn’t the job page’s own', () => {
  // use_job is for goods back on a job's invoice: the server's words say which job.
  expect((createCreditNote.errors ?? []).filter((c) => c !== 'use_job' && CREDIT_MESSAGES[c] === undefined)).toEqual([]);
});

it('starts a return with every unit and batch coming back, needing only a place, a reason and each unit’s condition; the refund waits for its account (D-037)', () => {
  const goods = (batches: [string, string][], serials: string[]) => ({ batches: batches.map(([batchId, qty]) => ({ batchId, batchNo: 'B1', qty })),
    units: serials.map((serialNo) => ({ serialNo, batchId: id(7) })) });
  const billed = (n: number, qty: string, of: ReturnType<typeof goods>) => ({ id: id(n), itemId: id(3), name: 'Fan', sku: 'FAN', qty, taxable: '100.00', goods: of });
  // A scooter by its serial, fans by their batch, and a service line, which has no goods to bring back.
  const all = [billed(2, '2.000', goods([[id(7), '2.000']], ['S1', 'S2'])), billed(4, '1.500', goods([[id(8), '1.500']], []))];
  const service = billed(5, '1.000', goods([], []));
  const start = returnAll({ total: '315.00', lines: all } as never);
  // Nothing is filled, so a person who refunds nothing can save at once.
  expect(start.refund).toEqual({ amount: '', accountId: '' });
  expect(wholeRefund({ total: '315.00', lines: all } as never, false)).toBe('315.00');
  // The invoice's total is refunded only when the note covers all of it: no service line, no unit already back, nothing credited.
  const short = billed(2, '3.000', goods([[id(7), '3.000']], ['S1', 'S2']));
  expect([wholeRefund({ total: '315.00', lines: [...all, service] } as never, false), wholeRefund({ total: '315.00', lines: [short] } as never, false),
    wholeRefund({ total: '315.00', lines: all } as never, true)]).toEqual(['', '', '']);
  // No condition is chosen for the person (D-059).
  expect(start.lines[0]?.conditions).toEqual([{ serialNo: 'S1', condition: '' }, { serialNo: 'S2', condition: '' }]);
  const lines = start.lines.map((l) => ({ ...l, conditions: l.conditions.map((c) => ({ ...c, condition: 'used' })) }));
  expect(creditSchema.parse({ ...start, lines, invoiceId: id(1), locationId: id(9), reason: 'Came back', refund: { amount: '315.00', accountId: id(6) } })).toMatchObject({
    kind: 'goods', refund: { amount: '315.00', accountId: id(6) },
    lines: [{ invoiceLineId: id(2), qty: '2', batches: [{ batchId: id(7), qty: '2' }], serials: ['S1', 'S2'] },
      { invoiceLineId: id(4), batches: [{ batchId: id(8) }] }],
  });
});

it('starts with neither value only nor goods back, and refuses to save until one is chosen (D-039); an opening invoice’s note is by value', () => {
  const values = { ...NEW_CREDIT, invoiceId: id(1), reason: 'Returned unused', lines: [line({})] };
  expect(creditSchema.safeParse(values).error?.issues.map((i) => [i.path, i.message])).toEqual([[['kind'], 'Choose value only or goods back']]);
  // Said with the other boxes on the first save, and starred: both read the schema with its boxes empty.
  expect(creditSchema.safeParse({ ...values, reason: '' }).error?.issues.map((i) => i.path[0])).toEqual(expect.arrayContaining(['reason', 'kind']));
  expect(creditSchema.safeParse({ ...values, kind: null }).error?.issues.map((i) => i.message)).toEqual(['Choose value only or goods back']);
  expect(openingCreditSchema.parse(values).kind).toBe('value');
});
