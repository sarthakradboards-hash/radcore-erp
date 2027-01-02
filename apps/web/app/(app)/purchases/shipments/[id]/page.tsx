'use client';
// One import shipment (RAD-278, D-001): its costs shared over the goods kept, freight by weight and the rest by value,
// and below it the boxes to change it. Nothing is posted yet.
import { formatDate } from '@radcore/lib-common';
import { deleteImportShipment, getImportShipment, listImportShipments, updateImportShipment } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { ConfirmDialog } from '../../../admin/shared.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { Missing } from '../../../../../components/ui/record/record.tsx';
import { Table } from '../../../../../components/ui/table/table.tsx';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { asQuantity, asWritten } from '../../../admin/decimal.ts';
import { focusSoon } from '../../../sales/text-rows.tsx';
import { costWords, PURCHASE_MESSAGES, showCost } from '../../shared.tsx';
import { ShipmentForm } from '../shipment-form.tsx';

export default function ShipmentPage() {
  const { id } = useParams<{ id: string }>();
  const { permissions } = useMe();
  const may = permissions.includes('bills:write') && permissions.includes('cost:read');
  const q = useApiQuery(getImportShipment, { id });
  const save = useApiMutation(updateImportShipment, { invalidates: [getImportShipment, listImportShipments] });
  const s = q.data;
  // The version the next save is made from, and the one the boxes were filled from. The boxes are filled again only by a
  // read of our own save, so a re-read of someone else's, or a failed one, leaves them as typed (D-086).
  const [version, setVersion] = useState<string>();
  const [filled, setFilled] = useState<string>();
  const router = useRouter();
  const remove = useApiMutation(deleteImportShipment, { invalidates: [listImportShipments] });
  const [deleting, setDeleting] = useState(false);
  const back = <p><Link href="/purchases/shipments">{t('purchases.shipment.back')}</Link></p>;
  if (q.data === undefined && q.error !== null) return <Missing back={back} text={t('purchases.shipment.missing')} error={q.error} retry={q.refetch} />;
  // Only a read made since the page opened fills the boxes, not what an earlier visit left behind.
  if (s === undefined || !q.isFetchedAfterMount) return <p>{t('loading')}</p>;
  if (version === undefined) setVersion(s.version);
  else if (s.version === version && filled !== version) setFilled(version);
  const share = (v: Parameters<typeof showCost>[0] | null) => (v === null ? '—' : showCost(v));
  return (
    <>
      <h1>{t('purchases.shipment.title', { reference: s.reference })}</h1>
      <p className="admin-notice">{t('purchases.shipment.notPosted')}</p>
      {s.withoutWeight.length === 0 ? null : <p className="admin-notice">{t('purchases.shipment.noWeight', { items: s.withoutWeight.join(', ') })}</p>}
      <dl className="admin-facts" aria-label={t('purchases.shipment.facts')}>
        <dt>{t('purchases.order.date')}</dt><dd>{formatDate(s.businessDate)}</dd>
        <dt>{t('purchases.shipment.receipts')}</dt>
        <dd>{s.receipts.map((r) => <div key={r.id}><Link href={`/purchases/receipts/${r.id}`}>{r.number}</Link>, {r.supplierName}
          {r.status === 'posted' ? '' : `, ${t('purchases.shipment.cancelled')}`}</div>)}</dd>
        <dt>{t('purchases.shipment.costs')}</dt>
        <dd>{s.costs.length === 0 ? t('purchases.none') : s.costs.map((c, i) => (
          <div key={i}>{t(`purchases.shipment.kind.${c.kind}`)}: {costWords(c.amount)}{c.note === null ? '' : `, ${c.note}`}</div>
        ))}</dd>
        <dt>{t('purchases.order.notes')}</dt><dd>{s.notes ?? t('purchases.order.noNotes')}</dd>
      </dl>
      <Table caption={t('purchases.shipment.split')} rows={s.lines} rowKey={(l) => `${l.receiptNumber} ${l.sku} ${l.qty}`} stack columns={[
        { header: t('purchases.bill.col.item'), cell: (l) => <>{l.name} ({l.sku})</> },
        { header: t('purchases.return.receipt'), cell: (l) => l.receiptNumber },
        { header: t('purchases.bill.col.qty'), numeric: true, cell: (l) => <>{asQuantity(l.qty)} {l.unit}</> },
        { header: t('purchases.shipment.col.weight'), numeric: true, cell: (l) => (l.weight === null ? '—' : asWritten(l.weight)) },
        { header: t('purchases.shipment.col.value'), numeric: true, cell: (l) => showCost(l.value) },
        { header: t('purchases.shipment.col.freight'), numeric: true, cell: (l) => share(l.freight) },
        { header: t('purchases.shipment.col.others'), numeric: true, cell: (l) => share(l.others) },
        { header: t('purchases.shipment.col.each'), numeric: true, cell: (l) => share(l.each) },
      ]} />
      {may ? (
        <>
          <h2 id="change-shipment" tabIndex={-1}>{t('purchases.shipment.change')}</h2>
          <ShipmentForm key={filled} labelledBy="change-shipment" initial={{
            businessDate: s.businessDate, reference: s.reference, notes: s.notes ?? '',
            receipts: s.receipts.map((r) => ({ receiptId: r.id, label: r.number ?? '' })),
            costs: s.costs.map((c) => ({ kind: c.kind, amount: typeof c.amount === 'string' ? c.amount : '', note: c.note ?? '' })),
          }} onSubmit={async (v) => { setVersion((await save.submit({ id, version, ...v })).version); later(t('purchases.shipment.saved')); focusSoon('#change-shipment'); }} />
          <p><button type="button" className="kit-button" onClick={() => setDeleting(true)}>{t('purchases.shipment.delete')}</button></p>
          <ConfirmDialog open={deleting} onOpenChange={setDeleting} messages={PURCHASE_MESSAGES} title={t('purchases.shipment.delete.title')}
            body={t('purchases.shipment.delete.body')} action={t('purchases.shipment.delete')} keep done={t('purchases.shipment.deleted')}
            onConfirm={async () => { await remove.submit({ id }); router.push('/purchases/shipments'); }} />
        </>
      ) : null}
    </>
  );
}
