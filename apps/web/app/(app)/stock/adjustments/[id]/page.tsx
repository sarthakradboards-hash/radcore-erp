'use client';
// One stock adjustment (RAD-144 on RAD-141's contracts), in the record layout: where it is, its lines in or out with their
// batches, serials (and a found unit's chassis number and condition) and value at cost, and what can be done next. A draft
// is edited, sent for someone else's approval, or deleted; nothing changes in stock until it's approved. A posted one is
// cancelled by its mirror (stock:approve). The server says whether each still may.
import { formatDate } from '@radcore/lib-common';
import {
  cancelStockAdjustment, deleteStockAdjustment, getStockAdjustment, listStockAdjustments, requestStockAdjustmentApproval,
  stockAdjustmentApproval,
} from '@radcore/lib-stock/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useState } from 'react';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { Missing, StatusBar } from '../../../../../components/ui/record/record.tsx';
import { Table } from '../../../../../components/ui/table/table.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { asQuantity } from '../../../admin/decimal.ts';
import { ConfirmDialog } from '../../../admin/shared.tsx';
import { CancelDocDialog, docSteps, STOCK_MESSAGES, Value } from '../../shared.tsx';

type Dialogs = 'send' | 'delete' | 'cancel' | null;

export default function StockAdjustmentPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { permissions } = useMe();
  const q = useApiQuery(getStockAdjustment, { id });
  const again = [getStockAdjustment, listStockAdjustments, stockAdjustmentApproval.listPending];
  const send = useApiMutation(requestStockAdjustmentApproval, { invalidates: again });
  const cancel = useApiMutation(cancelStockAdjustment, { invalidates: again });
  const remove = useApiMutation(deleteStockAdjustment, { invalidates: [listStockAdjustments, stockAdjustmentApproval.listPending] });
  const [dialog, setDialog] = useState<Dialogs>(null);
  const a = q.data;
  if (q.error !== null) return <Missing back={<p><Link href="/stock/adjustments">{t('stock.adjustment.back')}</Link></p>} text={t('stock.adjustment.missing')} error={q.error} retry={q.refetch} />;
  if (a === undefined) return <p>{t('loading')}</p>;
  const shut = (isOpen: boolean) => { if (!isOpen) setDialog(null); };
  const draft = a.status === 'draft';
  return (
    <>
      <h1>{a.number === null ? t('stock.adjustment.title.draft') : t('stock.adjustment.title', { number: a.number })}</h1>
      <StatusBar label={t('stock.status.step')} steps={docSteps(a.status)} current={a.status} />
      {draft ? <p className="admin-notice">{t(a.approval === 'pending' ? 'stock.approval.pending' : 'stock.approval.none')}</p> : null}
      <dl className="admin-facts" aria-label={t('stock.facts')}>
        <dt>{t('stock.place')}</dt><dd>{a.locationName}</dd>
        <dt>{t('stock.date')}</dt><dd>{formatDate(a.businessDate)}</dd>
        <dt>{t('stock.reason')}</dt><dd>{a.reason}</dd>
      </dl>
      <Table caption={t('stock.lines')} rows={a.lines} rowKey={(l) => l.id} stack columns={[
        { header: t('stock.line.item'), cell: (l) => <>{l.name} ({l.sku})</> },
        { header: t('stock.adjustment.direction'), cell: (l) => t(l.direction === 'in' ? 'stock.adjustment.direction.in' : 'stock.adjustment.direction.out') },
        { header: t('stock.adjustment.qty'), numeric: true, cell: (l) => asQuantity(l.qty) },
        { header: t('stock.line.batch'), cell: (l) => l.batches.map((b) => `${b.batchNo ?? t('stock.batch.none')} (${asQuantity(b.qty)})`).join(', ') },
        { header: t('stock.line.serials'), cell: (l) => l.serials.map((s) => (s.chassisNo === null ? s.serialNo : `${s.serialNo} / ${s.chassisNo}`)).join(', ') },
        { header: t('stock.adjustment.condition'), cell: (l) => l.condition === null ? '' : t(`stock.adjustment.condition.${l.condition}`) },
        { header: t('stock.line.value'), numeric: true, cell: (l) => <Value x={l.value} /> },
      ]} />
      <div className="kit-actions">
        {draft && permissions.includes('stock:count') ? (
          <>
            <Link className="kit-button" href={`/stock/adjustments/${id}/edit`}>{t('stock.edit')}</Link>
            {a.approval === 'pending' ? null
              : <button type="button" className="kit-button kit-button-primary" onClick={() => setDialog('send')}>{t('stock.send')}</button>}
            <button type="button" className="kit-button" onClick={() => setDialog('delete')}>{t('stock.delete')}</button>
          </>
        ) : null}
        {a.status === 'posted' && permissions.includes('stock:approve')
          ? <button type="button" className="kit-button" onClick={() => setDialog('cancel')}>{t('stock.cancelDoc')}</button> : null}
      </div>
      <ConfirmDialog open={dialog === 'send'} onOpenChange={shut} messages={STOCK_MESSAGES} title={t('stock.send.title')}
        body={t('stock.send.body')} action={t('stock.send')} done={t('stock.sent')} onConfirm={async () => { await send.submit({ id }); }} />
      <ConfirmDialog open={dialog === 'delete'} onOpenChange={shut} messages={STOCK_MESSAGES} title={t('stock.delete.title')}
        body={t('stock.delete.body')} action={t('stock.delete')} keep done={t('stock.deleted')}
        onConfirm={async () => { await remove.submit({ id }); router.push('/stock/adjustments'); }} />
      <CancelDocDialog open={dialog === 'cancel'} onOpenChange={shut} onCancel={(v) => cancel.submit({ id, ...v })} />
    </>
  );
}
