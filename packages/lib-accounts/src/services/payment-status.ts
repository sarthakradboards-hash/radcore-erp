// What a posted charge's payments leave it at, from v_document_paid (ADR-005 §7a): the one definition a list's rows and
// its filter both read, so the two can't disagree.
import { vDocumentPaid } from '@radcore/db/views';
import type { PaymentStatus } from '@radcore/lib-common';
import { and, type AnyColumn, eq, gt, isNull, lte, or, type SQL } from 'drizzle-orm';

/** A condition per status, on a query left-joined to v_document_paid; `owed` is what the document asks for. Only a posted
 * document has a status: the caller adds that. Credit notes or debit notes alone, with no money, are `reversed`. */
export function paymentStatusWhere(owed: AnyColumn): Record<PaymentStatus, SQL> {
  const { allocated, credited, paid } = vDocumentPaid;
  const nothing = or(isNull(paid), lte(paid, '0'));
  const settled = or(and(isNull(paid), lte(owed, '0')), lte(owed, paid));
  const byNotes = and(lte(allocated, '0'), gt(credited, '0'));
  return {
    not_paid: and(gt(owed, '0'), nothing) as SQL,
    partially_paid: and(gt(paid, '0'), gt(owed, paid)) as SQL,
    paid: and(settled, or(isNull(paid), gt(allocated, '0'), eq(credited, '0'))) as SQL,
    reversed: and(settled, byNotes) as SQL,
  };
}

/** A row's status from its four conditions, selected under these names; null unless it's posted. */
export const paymentStatusOf = (status: string, is: Record<PaymentStatus, unknown>): PaymentStatus | null =>
  (status === 'posted' ? (Object.keys(is) as PaymentStatus[]).find((k) => is[k] === true) ?? null : null);
