// What we owe suppliers (RAD-274): the To pay list and one supplier's open bills, re-exported by ./contract. The figures
// are the payables ageing's own (Creditors from the journal, v_open_bills). Like every contract file it imports only zod
// and lib-common (D5).
import { cost, dateString, idString, listInput, listOf, moneyString, sessionContract } from '@radcore/lib-common';
import { z } from 'zod';

const snapshot = { readOnly: true, isolation: 'repeatable read' } as const;
const signed = () => moneyString({ signed: true });
/** What a supplier is owed: the balance (below zero when we've paid more), what of it is overdue or falls due from today
 * to six days on, the earliest due date among the open bills, and what isn't on a bill (an advance, a credit not
 * applied, a journal), so the open bills and it add up to the balance. */
const owed = { outstanding: signed(), overdue: moneyString(), dueThisWeek: moneyString(), oldestDue: dateString().nullable(),
  notOnABill: signed() };

/** GET /to-pay (reports:read): every supplier with a balance or an open bill, most overdue first, then most owed, then
 * by name, and the whole side's totals whatever the filter or page. In the totals `outstanding` is only what is owed:
 * the suppliers we've paid more than we owe are added up apart, in `advances` (D-048). */
export const listToPay = sessionContract('GET', '/to-pay', 'reports:read', {
  tx: snapshot,
  input: listInput(z.object({ due: z.enum(['overdue', 'week']).optional() })),
  output: listOf(z.object({ partyId: idString(), name: z.string(), ...owed })).extend({ totals: z.object({ ...owed, advances: moneyString() }) }),
});

/** GET /to-pay/:id (reports:read): one supplier's figures and open bills, the one due first first; its credits with
 * something left, oldest first; and its credit applications not undone, newest first, 50 at most (RAD-275). Amounts are
 * costs; a document's supplier number is null to someone who may not read every such document. */
export const getToPay = sessionContract('GET', '/to-pay/:id', 'reports:read', {
  tx: snapshot,
  input: z.object({ id: idString() }),
  output: z.object({ party: z.object({ id: idString(), name: z.string(), creditDays: z.number().int() }), ...owed,
    bills: z.array(z.object({ table: z.string(), id: idString(), entryNumber: z.string(), number: z.string().nullable(),
      date: dateString(), due: dateString(), overdue: z.boolean(), amount: cost(moneyString()), paid: cost(moneyString()),
      open: cost(moneyString()) })),
    credits: z.array(z.object({ table: z.enum(['supplier_returns', 'supplier_credits', 'opening_payments']), id: idString(),
      entryNumber: z.string(), number: z.string().nullable(), date: dateString(), amount: cost(moneyString()), left: cost(moneyString()) })),
    applied: z.array(z.object({ id: idString(), creditTable: z.string(), creditId: idString(), creditNumber: z.string().nullable(),
      creditEntryNumber: z.string(), documentTable: z.string(), documentId: idString(), documentNumber: z.string().nullable(),
      documentEntryNumber: z.string(), amount: cost(moneyString()), date: dateString() })) }),
});
