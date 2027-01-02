'use client';
// One stock count (RAD-144 on RAD-141's contracts), in the record layout: where it is, what was found against the books and
// the difference that posts (worked out by the server, on read while a draft), and what can be done next. A draft is edited,
// sent for someone else's approval, or deleted; nothing changes in stock until it's approved (flow 7). A posted count is
// cancelled by its mirror (stock:approve). The server says whether each still may.
import { formatDate, formatMoment } from '@radcore/lib-common';
import {
  cancelStockCount, deleteStockCount, getStockCount, listStockCounts, requestStockCountApproval, stockCountApproval,
} from '@radcore/lib-stock/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useState } from 'react';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { FormView } from '../../../../../components/ui/record/form-view.tsx';
import { Missing, RelatedRecords, StatusBar } from '../../../../../components/ui/record/record.tsx';
import { Table } from '../../../../../components/ui/table/table.tsx';
import { useCrumb } from '../../../../../components/shell/crumb.ts';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { asQuantity } from '../../../admin/decimal.ts';
import { ConfirmDialog } from '../../../admin/shared.tsx';
import { CancelDocDialog, docSteps, STOCK_MESSAGES, Value, WrittenOff } from '../../shared.tsx';

type Dialogs = 'send' | 'delete' | 'cancel' | null;

export default function StockCountPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { permissions } = useMe();
  const q = useApiQuery(getStockCount, { id });
  const again = [getStockCount, listStockCounts, stockCountApproval.listPending];
  const send = useApiMutation(requestStockCountApproval, { invalidates: again });
  const cancel = useApiMutation(cancelStockCount, { invalidates: again });
  const remove = useApiMutation(deleteStockCount, { invalidates: [listStockCounts, stockCountApproval.listPending] });
  const [dialog, setDialog] = useState<Dialogs>(null);
  const c = q.data;
  useCrumb(c === undefined ? null : c.number ?? t('sales.draft'));
  if (q.error !== null) return <Missing back={<p><Link href="/stock/counts">{t('stock.count.back')}</Link></p>} text={t('stock.count.missing')} error={q.error} retry={q.refetch} />;
  if (c === undefined) return <p>{t('loading')}</p>;
  const shut = (isOpen: boolean) => { if (!isOpen) setDialog(null); };
  const draft = c.status === 'draft';
  const posted = c.status !== 'draft' && permissions.includes('journal:read');
  return (
    <>
      <FormView
        actions={(
          <>
            {draft && permissions.includes('stock:count') ? (
              <>
                <Link className="kit-button" href={`/stock/counts/${id}/edit`}>{t('stock.edit')}</Link>
                {c.approval === 'pending' ? null
                  : <button type="button" className="kit-button kit-button-primary" onClick={() => setDialog('send')}>{t('stock.send')}</button>}
                <button type="button" className="kit-button" onClick={() => setDialog('delete')}>{t('stock.delete')}</button>
              </>
            ) : null}
            {c.status === 'posted' && permissions.includes('stock:approve')
              ? <button type="button" className="kit-button" onClick={() => setDialog('cancel')}>{t('stock.cancelDoc')}</button> : null}
          </>
        )}
        status={<StatusBar label={t('stock.status.step')} steps={docSteps(c.status)} current={c.status} />}
        // What a posted count put in the books (a cancelled one's reversals with it).
        linked={posted ? <RelatedRecords label={t('books.journal.entries')}
          links={[{ label: t('books.journal.entries'), href: `/accounts/journal?sourceTable=stock_counts&sourceId=${id}` }]} /> : undefined}
        title={c.number === null ? t('stock.count.title.draft') : t('stock.count.title', { number: c.number })}
        fields={(
          <>
            {draft ? <p className="admin-notice">{t(c.approval === 'pending' ? 'stock.approval.pending' : 'stock.approval.none')}</p> : null}
            <dl className="admin-facts" aria-label={t('stock.facts')}>
              <dt>{t('stock.place')}</dt><dd>{c.locationName}</dd>
              <dt>{t('stock.count.countedAt')}</dt><dd>{formatMoment(c.countedAt)}</dd>
              <dt>{t('stock.date')}</dt><dd>{formatDate(c.businessDate)}</dd>
              <dt>{t('stock.reason')}</dt><dd>{c.reason}</dd>
            </dl>
          </>
        )}
        tabsLabel={t('stock.lines')}
        tabs={[{ key: 'lines', label: t('stock.lines'), content: (
          <Table caption={t('stock.lines')} rows={c.lines} rowKey={(l) => l.id} stack columns={[
            { header: t('stock.line.item'), cell: (l) => <>{l.name} ({l.sku})</> },
            { header: t('stock.line.batch'), cell: (l) => l.batchNo ?? t('stock.batch.none') },
            { header: t('stock.count.found'), numeric: true, cell: (l) => asQuantity(l.found) },
            { header: t('stock.count.book'), numeric: true, cell: (l) => asQuantity(l.book) },
            { header: t('stock.count.difference'), numeric: true, cell: (l) => asQuantity(l.difference) },
            { header: t('stock.line.serials'), cell: (l) => l.serials.join(', ') },
            { header: t('stock.line.value'), numeric: true, cell: (l) => <Value x={l.value} /> },
          ]} />
        ) }]} />
      <ConfirmDialog open={dialog === 'send'} onOpenChange={shut} messages={STOCK_MESSAGES} title={t('stock.send.title')}
        body={t('stock.send.body')} action={t('stock.send')} done={t('stock.sent')} onConfirm={async () => { await send.submit({ id }); }}>
        <WrittenOff lines={c.lines} />
      </ConfirmDialog>
      <ConfirmDialog open={dialog === 'delete'} onOpenChange={shut} messages={STOCK_MESSAGES} title={t('stock.delete.title')}
        body={t('stock.delete.body')} action={t('stock.delete')} keep done={t('stock.deleted')}
        onConfirm={async () => { await remove.submit({ id }); router.push('/stock/counts'); }} />
      <CancelDocDialog open={dialog === 'cancel'} onOpenChange={shut} onCancel={(v) => cancel.submit({ id, ...v })} />
    </>
  );
}
