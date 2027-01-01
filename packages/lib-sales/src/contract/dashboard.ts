// The sales dashboard's one read (RAD-211): posted invoices by month and by payment status, for the sales screen's tiles and charts.
import { dateRange, moneyString, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

const part = () => moneyString({ signed: true }); // below zero when a month's credit notes outweigh its invoices
const byStatus = z.object({ not_paid: part(), partially_paid: part(), paid: part(), reversed: part() });
const figures = { count: z.number().int().nonnegative(), total: moneyString(), byStatus, credited: moneyString() };

/**
 * GET /sales/dashboard (sales:dashboard; the figures at the person's sales:read record scope, as /sales/invoices is): the posted invoices whose business
 * date is in `dates` (all time if none), by calendar month, oldest first, and all together. `total` is what the invoices
 * ask, GST included, so it equals the sum of the invoice list's posted rows for the same dates. `byStatus` splits it by
 * the payment status the list shows; an invoice with none is in `total` only. A month with no posted invoice is left out,
 * so a chart fills it with zero.
 * `credited` is the posted credit notes dated in the month, GST included: `total` less it is what was really sold, and
 * `byStatus` splits that, each note under its invoice's status (so a part can be below zero). A month with credit notes
 * and no invoice is listed for them.
 */
export const getSalesDashboard = sessionContract('GET', '/sales/dashboard', 'sales:dashboard', {
  input: z.object({ dates: dateRange().optional() }),
  output: z.object({ months: z.array(z.object({ month: z.string(), ...figures })), ...figures }),
});
