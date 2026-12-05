'use client';
// Online orders (RAD-197, ADR-013 §3): the own store's orders that were held, never guessed (a test order, an unmapped
// variant, a total or tax off from lib-gst, a failed check). A person releases one as it is, or sets it aside with a
// reason (RC-140). Under online_orders:review; the other statuses are read-only history.
import { formatMoment, formatMoney } from '@radcore/lib-common';
import { closeOnlineOrderRefund, closeOnlinePayout, listOnlineOrders, ONLINE_ORDER_STATUSES, rejectOnlineOrder, releaseOnlineOrder } from '@radcore/lib-sales/contract';
import { useRef, useState } from 'react';
import type { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { TextAreaField } from '../../../../components/ui/form/fields.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { ConfirmDialog } from '../../admin/shared.tsx';
import { SALES_MESSAGES } from '../shared.tsx';

const ONLINE_MESSAGES = { ...SALES_MESSAGES, cannot_release: t('sales.online.err.cannot_release') };

type Row = z.output<typeof listOnlineOrders.output>['items'][number];
type Status = (typeof ONLINE_ORDER_STATUSES)[number];

export default function OnlineOrdersPage() {
  const may = useMe().permissions.includes('online_orders:review');
  const [status, setStatus] = useState<Status>('held');
  const [rejecting, setRejecting] = useState<Row | null>(null);
  const [releasing, setReleasing] = useState<Row | null>(null);
  const [closing, setClosing] = useState<Row | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const statusLine = useRef<HTMLDivElement>(null);
  const q = useApiQuery(listOnlineOrders, { status }, { enabled: may });
  const refresh = { invalidates: [listOnlineOrders] };
  const release = useApiMutation(releaseOnlineOrder, refresh);
  const reject = useApiMutation(rejectOnlineOrder, refresh);
  const closeRefund = useApiMutation(closeOnlineOrderRefund, refresh);
  const closePayout = useApiMutation(closeOnlinePayout, refresh);
  const columns: Column<Row>[] = [
    { id: 'received', header: t('sales.online.col.received'), cell: (r) => formatMoment(r.receivedAt) },
    { id: 'order', header: t('sales.online.col.order'), cell: (r) => r.label ?? '' },
    { id: 'customer', header: t('sales.online.col.customer'), cell: (r) => r.customerName ?? '' },
    { id: 'total', header: t('sales.online.col.total'), numeric: true, cell: (r) => (r.shopTotal === null ? '' : formatMoney(r.shopTotal)) },
    { id: 'why', header: t('sales.online.col.why'), cell: (r) => (r.decisionReason ?? r.reasons.map((x) => x.message).join('; ')) },
    { id: 'actions', header: t('sales.online.col.actions'), cell: (r) => (r.refundId !== null || r.payoutId !== null ? (
      <button type="button" className="kit-button" aria-label={t(r.payoutId === null ? 'sales.online.closeFor' : 'sales.online.closePayoutFor', { name: r.label ?? t('sales.online.thisEntry') })} onClick={() => setClosing(r)}>{t(r.payoutId === null ? 'sales.online.close' : 'sales.online.closePayout')}</button>
    ) : r.status !== 'held' ? null : (
      <>
        <button type="button" className="kit-button" onClick={() => setReleasing(r)}>{t('sales.online.release')}</button>
        <button type="button" className="kit-button" onClick={() => setRejecting(r)}>{t('sales.online.reject')}</button>
      </>
    )) },
  ];
  if (!may) return <><h1>{t('sales.online.title')}</h1><p className="admin-notice">{t('sales.online.cannot')}</p></>;
  return (
    <>
      <h1>{t('sales.online.title')}</h1>
      <p>{t('sales.online.intro')}</p>
      <div className="admin-toolbar">
        <label className="kit-field">
          <span>{t('sales.online.status')}</span>
          <select value={status} onChange={(e) => setStatus(e.target.value as Status)}>
            {ONLINE_ORDER_STATUSES.map((s) => <option key={s} value={s}>{t(`sales.online.status.${s}`)}</option>)}
          </select>
        </label>
      </div>
      <div role="status" ref={statusLine} tabIndex={-1}>{said}</div>
      <DataTable caption={t('sales.online.title')} columns={columns} rowKey={(r) => r.id} empty={t('sales.online.empty')} list={{
        items: q.data?.items ?? [], hasNextPage: false, fetchNextPage: () => undefined, isFetchingNextPage: false,
        isPending: q.isPending, error: q.error, refetch: () => void q.refetch(),
      }} />
      {releasing === null ? null : (
        <ConfirmDialog open onOpenChange={(open) => { if (!open) setReleasing(null); }} messages={ONLINE_MESSAGES}
          title={t('sales.online.releaseTitle', { name: releasing.label ?? '' })} body={t('sales.online.releaseBody')}
          action={t('sales.online.release')} done={t('sales.online.released')}
          onConfirm={async () => { await release.submit({ id: releasing.id }); }} />
      )}
      {closing === null ? null : (
        <FormDialog onOpenChange={(open) => { if (!open) setClosing(null); }} title={t(closing.payoutId === null ? 'sales.online.closeTitle' : 'sales.online.closePayoutTitle', { name: closing.label ?? t('sales.online.thisEntry') })}
          schema={closeOnlineOrderRefund.input.omit({ id: true })} defaultValues={{ reason: '' }} messages={ONLINE_MESSAGES}
          cancel={t('sales.cancel')} action={t(closing.payoutId === null ? 'sales.online.close' : 'sales.online.closePayout')}
          onSubmit={async (v) => { await (closing.payoutId === null ? closeRefund.submit({ id: closing.refundId ?? '', ...v }) : closePayout.submit({ id: closing.payoutId, ...v })); setClosing(null); setSaid(t('sales.online.closed'));
            // After the dialog gives its focus back, or its trap keeps it.
            setTimeout(() => statusLine.current?.focus(), 0); }}>
          <p>{t('sales.online.closeBody')}</p>
          <TextAreaField name="reason" label={t('sales.online.reason')} />
        </FormDialog>
      )}
      {rejecting === null ? null : (
        <FormDialog onOpenChange={(open) => { if (!open) setRejecting(null); }} title={t('sales.online.rejectTitle', { name: rejecting.label ?? '' })}
          schema={rejectOnlineOrder.input.omit({ id: true })} defaultValues={{ reason: '' }} messages={ONLINE_MESSAGES}
          cancel={t('sales.cancel')} action={t('sales.online.reject')}
          onSubmit={async (v) => { await reject.submit({ id: rejecting.id, ...v }); setRejecting(null); later(t('sales.online.rejected')); }}>
          <TextAreaField name="reason" label={t('sales.online.reason')} />
        </FormDialog>
      )}
    </>
  );
}
