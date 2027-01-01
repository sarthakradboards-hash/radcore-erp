'use client';
// One stock transfer (RAD-144 on RAD-141's contracts), in the record layout: from where to where, why, and its lines with their
// batches, serials and value at cost. A posted one is undone by its mirror (stock:move), refused once the goods have moved on
// (RC-124). One into a franchisee's place that waits for approval is a draft: it's sent again after a refusal, or deleted.
import { formatDate } from '@radcore/lib-common';
import {
  cancelStockTransfer, deleteStockTransfer, getStockTransfer, listStockTransfers, requestStockTransferApproval, stockTransferApproval,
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
import { useCrumb } from '../../../../../components/shell/crumb.ts';
import { asWritten } from '../../../admin/decimal.ts';
import { ConfirmDialog } from '../../../admin/shared.tsx';
import { CancelDocDialog, docSteps, STOCK_MESSAGES, Value } from '../../shared.tsx';

type Dialogs = 'send' | 'delete' | 'cancel' | null;

export default function StockTransferPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const mayMove = useMe().permissions.includes('stock:move');
  const q = useApiQuery(getStockTransfer, { id });
  const again = [getStockTransfer, listStockTransfers, stockTransferApproval.listPending];
  const send = useApiMutation(requestStockTransferApproval, { invalidates: again });
  const cancel = useApiMutation(cancelStockTransfer, { invalidates: again });
  const remove = useApiMutation(deleteStockTransfer, { invalidates: [listStockTransfers, stockTransferApproval.listPending] });
  const [dialog, setDialog] = useState<Dialogs>(null);
  const tr = q.data;
  useCrumb(tr === undefined ? null : tr.number ?? t('sales.draft'));
  if (q.error !== null) return <Missing back={<p><Link href="/stock/transfers">{t('stock.transfer.back')}</Link></p>} text={t('stock.transfer.missing')} error={q.error} retry={q.refetch} />;
  if (tr === undefined) return <p>{t('loading')}</p>;
  const shut = (isOpen: boolean) => { if (!isOpen) setDialog(null); };
  const draft = tr.status === 'draft';
  return (
    <>
      <h1>{tr.number === null ? t('stock.transfer.title.draft') : t('stock.transfer.title', { number: tr.number })}</h1>
      <StatusBar label={t('stock.status.step')} steps={docSteps(tr.status)} current={tr.status} />
      {draft ? <p className="admin-notice">{t(tr.approval === 'pending' ? 'stock.approval.pending' : 'stock.approval.none')}</p> : null}
      <dl className="admin-facts" aria-label={t('stock.facts')}>
        <dt>{t('stock.transfer.from')}</dt><dd>{tr.fromName}</dd>
        <dt>{t('stock.transfer.to')}</dt><dd>{tr.toName}</dd>
        <dt>{t('stock.date')}</dt><dd>{formatDate(tr.businessDate)}</dd>
        <dt>{t('stock.reason')}</dt><dd>{tr.reason}</dd>
      </dl>
      <Table caption={t('stock.lines')} rows={tr.lines} rowKey={(l) => l.id} stack columns={[
        { header: t('stock.line.item'), cell: (l) => <>{l.name} ({l.sku})</> },
        { header: t('stock.transfer.qty'), numeric: true, cell: (l) => asWritten(l.qty) },
        { header: t('stock.line.batch'), cell: (l) => l.batches.map((b) => `${b.batchNo ?? t('stock.batch.none')} (${asWritten(b.qty)})`).join(', ') },
        { header: t('stock.line.serials'), cell: (l) => l.serials.join(', ') },
        { header: t('stock.line.value'), numeric: true, cell: (l) => <Value x={l.value} /> },
      ]} />
      {mayMove ? (
        <div className="kit-actions">
          {draft && tr.approval !== 'pending'
            ? <button type="button" className="kit-button kit-button-primary" onClick={() => setDialog('send')}>{t('stock.transfer.resend')}</button> : null}
          {draft ? <button type="button" className="kit-button" onClick={() => setDialog('delete')}>{t('stock.delete')}</button> : null}
          {tr.status === 'posted' ? <button type="button" className="kit-button" onClick={() => setDialog('cancel')}>{t('stock.cancelDoc')}</button> : null}
        </div>
      ) : null}
      <ConfirmDialog open={dialog === 'send'} onOpenChange={shut} messages={STOCK_MESSAGES} title={t('stock.send.title')}
        body={t('stock.send.body')} action={t('stock.transfer.resend')} done={t('stock.sent')} onConfirm={async () => { await send.submit({ id }); }} />
      <ConfirmDialog open={dialog === 'delete'} onOpenChange={shut} messages={STOCK_MESSAGES} title={t('stock.delete.title')}
        body={t('stock.delete.body')} action={t('stock.delete')} keep done={t('stock.deleted')}
        onConfirm={async () => { await remove.submit({ id }); router.push('/stock/transfers'); }} />
      <CancelDocDialog open={dialog === 'cancel'} onOpenChange={shut} onCancel={(v) => cancel.submit({ id, ...v })} />
    </>
  );
}
