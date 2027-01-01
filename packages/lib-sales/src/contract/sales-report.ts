// The sales report (D-094, RAD-278): what was sold over two dates by product, salesperson, channel or store, and what
// customers paid by the money account it went into.
import { cost, dateString, moneyString, sessionContract } from '@radcore/lib-common';
import { exportContract } from '@radcore/lib-platform/contract';
import { z } from 'zod';

export const SALES_BY = ['product', 'salesperson', 'channel', 'store', 'payment'] as const;

const signed = () => moneyString({ signed: true });
const filter = z.object({ by: z.enum(SALES_BY), from: dateString(), to: dateString() })
  .refine((r) => r.from <= r.to, { error: 'The start date is after the end date', path: ['to'] });
// `cost` and `profit` are costs (masked without cost:read); money received has neither.
const figures = { amount: signed(), cost: cost(signed()).nullable(), profit: cost(signed()).nullable() };

/**
 * GET /reports/sales-by (reports:read). `amount` is posted invoices' lines less posted credit notes' lines, before GST,
 * each by its own date; a credit note against an opening invoice stays out, as that sale was never in these figures.
 * `qty` is given by product only. By payment, `amount` is posted receipts less refunds to customers, as the money account
 * got it (after TDS): what was collected in the range, whichever bills it paid.
 */
export const salesByContract = sessionContract('GET', '/reports/sales-by', 'reports:read', {
  tx: { readOnly: true, isolation: 'repeatable read' },
  input: filter,
  output: z.object({
    // shortcut: every group, no pages. They're the catalogue, staff, shops and accounts; page once one passes a few thousand.
    rows: z.array(z.object({ key: z.string(), name: z.string(), qty: z.string().nullable(), ...figures })),
    totals: z.object(figures),
  }),
});

/** POST /sales/sales-by/exports (reports:read): the same rows, then the totals. */
export const salesByExport = exportContract('sales.sales-by', 'reports:read', filter, ['Name', 'Quantity', 'Amount', 'Cost', 'Profit'],
  { Cost: 'cost', Profit: 'cost' } as const);
