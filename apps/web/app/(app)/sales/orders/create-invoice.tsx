'use client';
// "Create invoice" on an order (RAD-222): a draft invoice of what is delivered on this order and not yet billed, at the
// order's rates. The person checks it and confirms it on the invoice's own page; the server holds every limit.
import { indiaDate } from '@radcore/lib-common';
import { createInvoice, listInvoices, listToInvoice } from '@radcore/lib-sales/contract';
import { useRouter } from '../../../../components/ui/page-router.ts';
import { useEffect, useState } from 'react';
import { ApiError } from '../../../../lib/api-client.ts';
import { useApiList, useApiMutation } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { INVOICE_MESSAGES } from '../invoices/shared.ts';
import { sectionsLeftOut, type SavedText } from '../text-rows.tsx';
import { carryTexts } from './invoice-texts.ts';

/** Which of these deliveries still wait to be invoiced; none until the whole of the customer's list is read. */
export function useToInvoice(partyId: string, deliveryIds: readonly string[]) {
  const waiting = useApiList(listToInvoice, { filter: { partyId } }, { enabled: deliveryIds.length > 0 });
  // The list is the customer's, oldest first, so this order's deliveries can be on a later page.
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = waiting;
  useEffect(() => { if (hasNextPage && !isFetchingNextPage) fetchNextPage(); });
  return hasNextPage ? [] : waiting.items.filter((d) => deliveryIds.includes(d.id));
}

export function CreateInvoice({ partyId, deliveryIds, texts, note }: { partyId: string; deliveryIds: readonly string[]; texts: readonly SavedText[];
  /** A line shown with the button, only while there is something to invoice. */
  note?: string | undefined }) {
  const router = useRouter();
  const create = useApiMutation(createInvoice, { invalidates: [listInvoices] });
  const [problem, setProblem] = useState('');
  // Stays pressed after a save until the page changes, so a second click can't make a second draft.
  const [busy, setBusy] = useState(false);
  const due = useToInvoice(partyId, deliveryIds);
  if (due.length === 0) return null;
  const picked = due.flatMap((d) => d.lines.map((l) => ({ deliveryLineId: l.id, qty: l.qtyToInvoice, orderLineNo: l.orderLineNo })));
  const left = sectionsLeftOut(texts, carryTexts(picked, texts).texts);
  const start = async () => {
    if (busy) return;
    setBusy(true);
    setProblem('');
    try {
      const carried = carryTexts(picked, texts);
      const { id } = await create.submit({ partyId, businessDate: indiaDate(new Date()), notes: null, ...carried });
      router.push(`/sales/invoices/${id}`);
    } catch (e) {
      setBusy(false);
      setProblem(e instanceof ApiError ? INVOICE_MESSAGES[e.code] ?? e.message : t('error.title'));
    }
  };
  return (
    <>
      {note === undefined ? null : <p className="admin-notice">{note}</p>}
      <button type="button" className="kit-button kit-button-primary" aria-disabled={busy} onClick={() => void start()}>{t('sales.order.createInvoice')}</button>
      {left === 0 ? null : <p className="admin-notice">{t(left === 1 ? 'sales.texts.leftOut.one' : 'sales.texts.leftOut.many', { n: String(left) })}</p>}
      {problem === '' ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
    </>
  );
}
