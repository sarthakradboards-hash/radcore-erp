'use client';
// One supplier return (RAD-143 on RAD-140's contracts): the rejects that went back, and each line split as the server splits it
// (ADR-008 §8): its unbilled part, back against Goods Received Not Billed at the receipt's rate, then its billed part, debited
// against each bill that billed it at that bill's rate and GST. The debit note totals the billed parts and is applied to those
// bills as it posts. A draft is edited, posted or deleted; a posted one is printed (the statutory debit note) or cancelled.
import { formatDate, formatMoney, indiaDate, type Masked, reason as reasonString, dateString, stateName } from '@radcore/lib-common';
import {
  cancelSupplierReturn, deleteSupplierReturn, getSupplierReturn, listSupplierReturns, postSupplierReturn, printSupplierReturn,
} from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { TextAreaField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { Missing, StatusBar } from '../../../../../components/ui/record/record.tsx';
import { Table } from '../../../../../components/ui/table/table.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { documentHref } from '../../../accounts/collect/document-href.ts';
import { asPrice, asQuantity } from '../../../admin/decimal.ts';
import { ConfirmDialog } from '../../../admin/shared.tsx';
import { PrintButtons } from '../../../sales/print-buttons.tsx';
import { costWords, RETURN_MESSAGES, showCost } from '../../shared.tsx';
import { dated } from '../../../../../components/ui/dated.tsx';

type Dialogs = 'post' | 'delete' | 'cancel' | null;
type Status = 'draft' | 'posted' | 'cancelled';
const cancelSchema = z.object({ businessDate: dateString(), reason: reasonString() });
// A return's cancel is refused over its own credit, not a bill's payments (RAD-275).
const CANCEL_MESSAGES = { ...RETURN_MESSAGES, still_applied: t('purchases.return.err.still_applied') };
const steps = (s: Status) => (s === 'cancelled' ? ['draft', 'posted', 'cancelled'] as const : ['draft', 'posted'] as const)
  .map((key) => ({ key, label: t(`purchases.bill.status.${key}`) }));
const gst = (x: { cgst: string | Masked | null; sgst: string | Masked | null; igst: string | Masked | null }) =>
  [x.cgst, x.sgst, x.igst].filter((v): v is string => typeof v === 'string').map((v) => formatMoney(v)).join(' + ');

// What an application names: its number, linked where there is a page to open; "another bill" to someone who may not see it.
function named(table: string, id: string, number: string | null) {
  const href = number === null ? null : documentHref(table, id);
  if (href === null) return number ?? t('purchases.return.otherBill');
  return <Link href={href}>{number}</Link>;
}

export default function SupplierReturnPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const mayWrite = useMe().permissions.includes('supplier_returns:write');
  const sees = useMe().permissions.includes('cost:read');
  const q = useApiQuery(getSupplierReturn, { id });
  const again = [getSupplierReturn, listSupplierReturns];
  const post = useApiMutation(postSupplierReturn, { invalidates: again });
  const cancel = useApiMutation(cancelSupplierReturn, { invalidates: again });
  const remove = useApiMutation(deleteSupplierReturn, { invalidates: [listSupplierReturns] });
  const [dialog, setDialog] = useState<Dialogs>(null);
  const r = q.data;
  const back = <p><Link href="/purchases/returns">{t('purchases.return.back')}</Link></p>;
  if (q.error !== null) return <Missing back={back} text={t('purchases.return.missing')} error={q.error} retry={q.refetch} />;
  if (r === undefined) return <p>{t('loading')}</p>;
  const shut = (isOpen: boolean) => { if (!isOpen) setDialog(null); };
  const draft = r.status === 'draft';
  const dn = r.debitNote;
  return (
    <>
      <h1>{r.number === null ? t('purchases.return.title.draft') : t('purchases.return.title', { number: r.number })}</h1>
      <StatusBar label={t('purchases.status.step')} steps={steps(r.status)} current={r.status} />
      {r.amountsNote === null ? null : <p className="admin-notice">{r.amountsNote}</p>}
      <dl className="admin-facts" aria-label={t('purchases.return.facts')}>
        <dt>{t('purchases.order.supplier')}</dt><dd>{r.supplierName}</dd>
        <dt>{t('purchases.return.place')}</dt><dd>{r.locationName}</dd>
        <dt>{t('purchases.order.date')}</dt><dd>{formatDate(r.businessDate)}</dd>
        <dt>{t('purchases.return.reason')}</dt><dd>{r.reason}</dd>
        <dt>{t('purchases.order.notes')}</dt><dd>{r.notes ?? t('purchases.order.noNotes')}</dd>
        <dt>{t('purchases.return.unbilledValue')}</dt><dd>{showCost(r.unbilledValue)}</dd>
        {r.cancelReason === null ? null : <><dt>{t('purchases.bill.cancelReason')}</dt><dd>{r.cancelReason}</dd></>}
      </dl>
      <Table caption={t('purchases.return.lines')} rows={r.lines} rowKey={(l) => l.id} stack columns={[
        { header: t('purchases.bill.col.item'), cell: (l) => <>{l.name} ({l.sku})</> },
        { header: t('purchases.return.receipt'), cell: (l) => l.receiptId === null ? '' : <Link href={`/purchases/receipts/${l.receiptId}`}>{l.receiptNumber}</Link> },
        { header: t('purchases.bill.col.qty'), numeric: true, cell: (l) => <>{asQuantity(l.qty)} {l.unit}</> },
        { header: t('purchases.return.batchesAndUnits'), cell: (l) => [...l.batches.map((b) => `${b.batchNo} (${asQuantity(b.qty)})`), ...l.serials].join(', ') },
        { header: t('purchases.return.unbilled'), cell: (l) => t('purchases.return.unbilledPart', { qty: asQuantity(l.unbilledQty), rate: costWords(l.rate, asPrice), value: costWords(l.unbilledValue) }) },
        { header: t('purchases.return.billed'), cell: (l) => (
          l.billed.length === 0 ? t('purchases.none') : (
            <ul>
              {l.billed.map((b) => (
                <li key={b.billLineId}>
                  <Link href={`/purchases/bills/${b.billId}`}>{b.billNumber}</Link>: {t('purchases.return.billedPart',
                    { qty: asQuantity(b.qty), rate: costWords(b.rate, asPrice), taxable: costWords(b.taxable), gst: typeof b.taxable === 'string' ? gst(b) : t('kit.masked') })}
                </li>
              ))}
            </ul>
          )
        ) },
      ]} />
      <h2>{t('purchases.return.debitNote')}</h2>
      {dn === null ? <p>{t('purchases.return.noDebit')}</p> : (
        <dl className="admin-facts" aria-label={t('purchases.return.debitNote')}>
          <dt>{t('purchases.col.number')}</dt><dd>{dn.number ?? t('purchases.return.debitOnPost')}</dd>
          {dn.placeOfSupply === null ? null : <><dt>{t('sales.amounts.placeOfSupply')}</dt><dd>{stateName(dn.placeOfSupply) ?? dn.placeOfSupply}</dd></>}
          <dt>{t('sales.amounts.taxable')}</dt><dd>{showCost(dn.taxable)}</dd>
          {dn.cgst === null ? null : <><dt>{t('sales.amounts.cgst')}</dt><dd>{showCost(dn.cgst)}</dd></>}
          {dn.sgst === null ? null : <><dt>{t('sales.amounts.sgst')}</dt><dd>{showCost(dn.sgst)}</dd></>}
          {dn.igst === null ? null : <><dt>{t('sales.amounts.igst')}</dt><dd>{showCost(dn.igst)}</dd></>}
          <dt>{t('sales.amounts.roundOff')}</dt><dd>{showCost(dn.roundOff)}</dd>
          <dt>{t('sales.amounts.total')}</dt><dd>{showCost(dn.total)}</dd>
        </dl>
      )}
      {r.applications.length === 0 ? null : (
        <>
          <h3>{t('purchases.return.applied')}</h3>
          <ul>
            {r.applications.map((a) => (
              <li key={a.id}>
                {named(a.documentTable, a.documentId, a.documentNumber)}: {dated(t('purchases.return.appliedTo', { amount: costWords(a.amount), date: formatDate(a.businessDate) }))}
                {a.reversed ? `, ${t('purchases.return.reversed')}` : ''}
              </li>
            ))}
          </ul>
        </>
      )}
      {r.status === 'draft' || !sees ? null : <div className="kit-actions"><PrintButtons contract={printSupplierReturn} id={id} papers={['a4']} /></div>}
      {mayWrite ? (
        <div className="kit-actions">
          {draft ? <Link className="kit-button" href={`/purchases/returns/${id}/edit`}>{t('purchases.edit')}</Link> : null}
          {draft ? <button type="button" className="kit-button kit-button-primary" onClick={() => setDialog('post')}>{t('purchases.return.post')}</button> : null}
          {draft ? <button type="button" className="kit-button" onClick={() => setDialog('delete')}>{t('purchases.delete')}</button> : null}
          {r.status === 'posted' ? <button type="button" className="kit-button" onClick={() => setDialog('cancel')}>{t('purchases.bill.cancel')}</button> : null}
        </div>
      ) : null}

      <ConfirmDialog open={dialog === 'post'} onOpenChange={shut} messages={RETURN_MESSAGES} title={t('purchases.return.post.title')}
        body={t('purchases.return.post.body')} action={t('purchases.return.post')} done={t('purchases.return.posted.plain')}
        onConfirm={async () => {
          const p = await post.submit({ id });
          return p.debitNoteNumber === null ? t('purchases.return.posted', { number: p.number })
            : t('purchases.return.postedWithDebit', { number: p.number, debit: p.debitNoteNumber });
        }} />
      <ConfirmDialog open={dialog === 'delete'} onOpenChange={shut} messages={RETURN_MESSAGES} title={t('purchases.return.delete.title')}
        body={t('purchases.return.delete.body')} action={t('purchases.delete')} keep done={t('purchases.deleted')}
        onConfirm={async () => { await remove.submit({ id }); router.push('/purchases/returns'); }} />
      <FormDialog open={dialog === 'cancel'} onOpenChange={shut} title={t('purchases.return.cancel.title')}
        description={t('purchases.return.cancel.body')} schema={cancelSchema} defaultValues={{ businessDate: indiaDate(new Date()), reason: '' }}
        messages={CANCEL_MESSAGES} keep cancel={t('kit.reason.keep')} action={t('purchases.bill.cancel')}
        onSubmit={async (v) => { await cancel.submit({ id, ...v }); setDialog(null); later(t('purchases.return.cancelled')); }}>
        <TextField name="businessDate" label={t('purchases.bill.cancel.date')} type="date" />
        <TextAreaField name="reason" label={t('admin.reason')} />
      </FormDialog>
    </>
  );
}
