// Whether the customer has paid an invoice, for commission (D-055). Not the invoice list's payment status: here the
// customer's credit from another, paid sale is their money too.
import { creditNotes, invoices, salesTx } from '@radcore/db/sales';
import { vDocumentPaid } from '@radcore/db/views';
import { creditsOn } from '@radcore/lib-accounts';
import { dec } from '@radcore/lib-common';
import { type Ctx, listScope } from '@radcore/lib-platform';
import { and, eq, inArray } from 'drizzle-orm';

/** These invoices, with those the customer has paid in full, for a reader of the books (agents:read). Counted: money
 * allocated, an advance carried from Vyapar, the invoice's own credit notes beside either, and a credit note of another
 * invoice that is itself paid. Own credit notes alone are no payment.
 * shortcut: a note on an opening invoice never counts; judge the opening invoice's own payments if one is met. */
export async function invoicesPaid(ctx: Ctx, ids: readonly string[]) {
  const read = async (wanted: readonly string[]) => salesTx(ctx).select({ id: invoices.id, number: invoices.number, status: invoices.status,
    owner: invoices.owner, total: invoices.total, allocated: vDocumentPaid.allocated }).from(invoices)
    .leftJoin(vDocumentPaid, and(eq(vDocumentPaid.documentTable, 'invoices'), eq(vDocumentPaid.documentId, invoices.id)))
    .where(and(inArray(invoices.id, [...wanted]), listScope(ctx, 'agents:read', invoices.owner)));
  // The invoices asked for, and every sale whose credit note settles any of them, however far back.
  const all: Awaited<ReturnType<typeof read>> = [];
  const credits: Awaited<ReturnType<typeof creditsOn>> = [];
  const source = new Map<string, string | null>();
  const met = new Set<string>();
  for (let next: string[] = [...new Set(ids)]; next.length > 0;) {
    for (const id of next) met.add(id);
    all.push(...await read(next));
    const more = await creditsOn(ctx, 'invoices', next);
    credits.push(...more);
    const notes = await salesTx(ctx).select({ id: creditNotes.id, invoiceId: creditNotes.invoiceId }).from(creditNotes)
      .where(and(inArray(creditNotes.id, more.filter((c) => c.creditTable === 'credit_notes').map((c) => c.creditId)),
        listScope(ctx, 'agents:read', creditNotes.owner)));
    for (const n of notes) source.set(n.id, n.invoiceId);
    next = [...new Set(notes.flatMap((n) => (n.invoiceId === null || met.has(n.invoiceId) ? [] : [n.invoiceId])))];
  }
  // None is paid to begin with, and credit counts only from a sale already found paid: so sales that only credit each
  // other stay unpaid, whichever are asked for together.
  const paid = new Set<string>();
  const covered = (i: (typeof all)[number]) => {
    let own = dec('0'), money = dec(i.allocated ?? '0'), credited = dec('0');
    for (const c of credits.filter((x) => x.documentId === i.id)) {
      credited = credited.plus(dec(c.amount));
      const from = source.get(c.creditId);
      if (c.creditTable === 'opening_receipts' || (from !== i.id && paid.has(from ?? ''))) money = money.plus(dec(c.amount));
      else if (from === i.id) own = own.plus(dec(c.amount));
    }
    return dec(i.total).lte(money.plus(own)) && (money.gt(0) || credited.isZero());
  };
  for (let size = -1; size !== paid.size;) {
    size = paid.size;
    for (const i of all) if (i.status === 'posted' && covered(i)) paid.add(i.id);
  }
  return { found: all.filter((i) => ids.includes(i.id)), paid };
}
