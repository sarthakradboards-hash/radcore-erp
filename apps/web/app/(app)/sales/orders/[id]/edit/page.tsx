'use client';
// Editing an order (RAD-125): a draft is rewritten whole, and a confirmed order's lines too, through the checks again
// (ADR-007 §1): the server may ask for an override, or refuse what has already been delivered. A closed or cancelled
// order is no longer edited.
import { Missing } from '../../../../../../components/ui/record/record.tsx';
import { getOrder, listOrders, updateOrder } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useRouter } from '../../../../../../components/ui/page-router.ts';
import { NotEditable } from '../../../not-editable.tsx';
import { later } from '../../../../../../components/ui/live-region.tsx';
import { useApiMutation, useApiQuery } from '../../../../../../lib/api/query.ts';
import { t } from '../../../../../../lib/i18n/index.ts';
import { asPrice, asWritten } from '../../../../admin/decimal.ts';
import { DocumentForm, rowsOf } from '../../../document-form.tsx';
import { useCrumb } from '../../../../../../components/shell/crumb.ts';
import { MaySave } from '../../../../may-save.tsx';

export default function EditOrderPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const q = useApiQuery(getOrder, { id });
  useCrumb(q.data === undefined ? null : q.data.number ?? t('sales.draft'));
  const update = useApiMutation(updateOrder, { invalidates: [getOrder, listOrders] });
  const order = q.data;
  // The version of what the form started from, not of a later re-read, which wouldn't change what's in its boxes.
  const [version, setVersion] = useState<string>();
  if (order !== undefined && version === undefined) setVersion(order.version);
  const back = <p><Link href={`/sales/orders/${id}`}>{t('sales.back')}</Link></p>;
  // A failed re-read keeps the form and what was typed in it: only a first read that fails replaces it.
  if (q.data === undefined && q.error !== null) return <Missing back={back} text={t('sales.missing')} error={q.error} retry={q.refetch} />;
  if (order === undefined) return <p>{t('loading')}</p>;
  if (order.status !== 'draft' && order.status !== 'confirmed') {
    return <NotEditable href={`/sales/orders/${id}`} status={order.status} />;
  }
  return (
    <MaySave by={updateOrder}>
      {back}
      <h1 id="edit-order">{t('sales.order.edit.title')}</h1>
      <DocumentForm labelledBy="edit-order" quote={false} fixed={order.status === 'confirmed'} shipTo={order.shipTo} submit={t('sales.order.save')} messages={{ version_changed: t('sales.err.stale') }} party={{ id: order.partyId, name: order.partyName }} agent={order.agent}
        initial={{ partyId: order.partyId, businessDate: order.businessDate, validUntil: '', notes: order.notes ?? '', agentId: order.agent?.id ?? '',
          lines: rowsOf(order.lines.map((l) => ({ itemId: l.itemId, qty: asWritten(l.qty), rate: asPrice(l.rate), discountPercent: asWritten(l.discountPercent) })), order.texts) }}
        onSubmit={async ({ partyId, businessDate, notes, lines, texts, shipTo, agentId }) => {
          await update.submit({ id, version, partyId, businessDate, notes, lines, texts, agentId, ...(shipTo === undefined ? {} : { shipTo }) });
          later(t('sales.order.saved'));
          router.push(`/sales/orders/${id}`);
        }} />
    </MaySave>
  );
}
