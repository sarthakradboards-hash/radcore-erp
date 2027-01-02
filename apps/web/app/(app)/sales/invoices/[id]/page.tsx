'use client';
// One invoice (RAD-125 on RAD-113's contract), in the record layout: where it is (the status bar), its facts (the issuer and
// buyer frozen when it was posted, the place of supply), its lines with the GST worked out, and its totals. A draft is
// edited, posted (the checks run; when they find issues the dialog names them and offers to ask for an override) or
// deleted. A posted invoice is cancelled with a date and a reason, which mirrors its entry and opens its deliveries for
// invoicing again. invoices:write and invoices:cancel are the server's keys; it says whether the status still allows it.
import { dateString, formatDate, formatMoment, formatMoney, indiaDate, isMasked, stateName, type Masked, formatRate } from '@radcore/lib-common';
import { cancelInvoice, deleteInvoice, getInvoice, listInvoices, postInvoice, printInvoice, requestInvoiceOverride } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { Fragment, type ReactNode, useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { TextAreaField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { Pii } from '../../../../../components/ui/masked.tsx';
import { FormView } from '../../../../../components/ui/record/form-view.tsx';
import { CountCards, Missing, RelatedRecords, StatusBar } from '../../../../../components/ui/record/record.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { Table } from '../../../../../components/ui/table/table.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { asQuantity, asWritten } from '../../../admin/decimal.ts';
import { ConfirmDialog } from '../../../admin/shared.tsx';
import { OverrideConfirm } from '../../override-confirm.tsx';
import { AmountsNote, SALES_MESSAGES } from '../../shared.tsx';
import { invoiceSteps } from '../../status.ts';
import { INVOICE_CANCEL_MESSAGES, INVOICE_MESSAGES, type Invoice } from '../shared.ts';
import { PrintButtons } from '../../print-buttons.tsx';
import { SendInvoice } from '../../send-invoice.tsx';
import { useCrumb } from '../../../../../components/shell/crumb.ts';
import { useInvoicePayment } from '../register-payment.tsx';
import { JournalButton, PaymentBadge } from '../../../payment-status.tsx';
import { CreditedBadge } from '../credited-badge.tsx';
import { rowsAmong, textCell } from '../../text-rows.tsx';

const cancelSchema = z.object({ businessDate: dateString(), reason: cancelInvoice.input.shape.reason });
type Dialogs = 'post' | 'cancel' | 'delete' | null;

/** A line's money figure; empty while a draft's can't be worked out. */
const money = (x: string | null) => (x === null ? '' : formatMoney(x));

function Totals({ i }: { i: Invoice }) {
  const rows: [string, string][] = [
    [t('sales.invoice.taxable'), formatMoney(i.taxable)], [t('sales.invoice.cgst'), formatMoney(i.cgst)],
    [t('sales.invoice.sgst'), formatMoney(i.sgst)], [t('sales.invoice.igst'), formatMoney(i.igst)],
    [t('sales.invoice.cess'), formatMoney(i.cess)], [t('sales.invoice.roundOff'), formatMoney(i.roundOff)],
    [t('sales.invoice.total'), formatMoney(i.total)],
  ];
  return (
    <dl className="admin-facts record-totals" aria-label={t('sales.invoice.totals', { number: i.number ?? t('sales.draft') })}>
      {rows.map(([label, value]) => {
        const grand = label === t('sales.invoice.total') ? 'record-grand' : undefined;
        return <Fragment key={label}><dt className={grand}>{label}</dt><dd className={grand}>{value}</dd></Fragment>;
      })}
    </dl>
  );
}

function Lines({ i }: { i: Invoice }) {
  // The condition shows only when some unit billed isn't new: it prints on the invoice and the buyer's copy (RAD-112).
  const condition = i.lines.some((l) => l.unitCondition !== null);
  // A section or a note sits among the lines after the item line it follows, in the item column only (RAD-228).
  type Row = { line: Invoice['lines'][number] } | { kind: 'section' | 'note'; text: string };
  const rows: Row[] = rowsAmong(i.lines, i.texts, (line) => ({ line }));
  const num = (f: (l: Invoice['lines'][number]) => ReactNode) => (r: Row): ReactNode => ('line' in r ? f(r.line) : '');
  return (
    <Table caption={i.number === null ? t('sales.lines') : t('sales.lines.of', { number: i.number })} rows={rows} rowKey={(r) => ('line' in r ? r.line.id : `${r.kind}-${rows.indexOf(r)}`)} stack columns={[
      // One element for the item and its units: a phone card's cell is a flex row, which would set them side by side.
      { header: t('sales.line.item'), cell: (r) => ('line' in r
        ? <div>{r.line.name} ({r.line.sku}){r.line.serialText === null ? null : <div className="record-note">{r.line.serialText}</div>}</div> : textCell(r)) },
      condition && { header: t('sales.invoice.col.condition'), cell: num((l) => l.unitCondition === null ? '' : t(`sales.invoice.condition.${l.unitCondition}`)) },
      { header: t('sales.invoice.hsn'), cell: num((l) => l.hsn ?? '') },
      { header: t('sales.line.qty'), numeric: true, cell: num((l) => asQuantity(l.qty)) },
      { header: t('sales.line.rate'), numeric: true, cell: num((l) => formatRate(l.rate)) },
      { header: t('sales.line.discount'), numeric: true, cell: num((l) => asWritten(l.discountPercent)) },
      { header: t('sales.invoice.taxable'), numeric: true, cell: num((l) => money(l.taxable)) },
      { header: t('sales.invoice.cgst'), numeric: true, cell: num((l) => money(l.cgst)) },
      { header: t('sales.invoice.sgst'), numeric: true, cell: num((l) => money(l.sgst)) },
      { header: t('sales.invoice.igst'), numeric: true, quietZero: true, cell: num((l) => money(l.igst)) },
      { header: t('sales.invoice.lineTotal'), numeric: true, cell: num((l) => money(l.lineTotal)) },
    ]} />
  );
}

/** Address lines as one, each part masked on its own for a person who may not see it. */
function Address({ parts }: { parts: readonly (string | Masked | null)[] }) {
  const shown = parts.filter((p): p is string | Masked => p !== null);
  // The parts are masked together (one key sees them all), so a hidden address says "Hidden" once, not once per part.
  const hidden = shown.find(isMasked);
  if (hidden !== undefined) return <Pii value={hidden} />;
  return shown.length === 0 ? t('admin.items.none') : shown.map((p, n) => <span key={n}>{n > 0 ? ', ' : null}<Pii value={p} /></span>);
}

function Facts({ i }: { i: Invoice }) {
  const { buyer, shipTo } = i;
  return (
    <dl className="admin-facts" aria-label={t('sales.facts')}>
      <dt>{t('sales.party')}</dt><dd>{i.partyName}</dd>
      <dt>{t('sales.date')}</dt><dd>{formatDate(i.businessDate)}</dd>
      {i.dueDate === null ? null : <><dt>{t('sales.invoice.dueDate')}</dt><dd>{formatDate(i.dueDate)}</dd></>}
      {i.emailedAt === null ? null : <><dt>{t('sales.quote.emailedOn')}</dt><dd>{t('sales.quote.emailedBy',
        { when: formatMoment(i.emailedAt), who: i.emailedBy?.displayName ?? t('sales.quote.emailedSomeone') })}</dd></>}
      {i.approvedBy === null ? null : <><dt>{t('sales.approvedBy')}</dt><dd><Link href={`/sales/orders/${i.approvedBy.id}`}>{i.approvedBy.number}</Link></dd></>}
      {i.placeOfSupply === null ? null : <><dt>{t('sales.invoice.placeOfSupply')}</dt><dd>{stateName(i.placeOfSupply) ?? i.placeOfSupply}</dd></>}
      {buyer === null ? null : (
        <>
          <dt>{t('sales.invoice.buyer')}</dt><dd>{buyer.name}</dd>
          <dt>{t('sales.invoice.buyer.gstin')}</dt><dd>{buyer.gstin ?? t('sales.invoice.unregistered')}</dd>
          <dt>{t('sales.invoice.buyer.address')}</dt>
          <dd><Address parts={[buyer.addressLine1, buyer.addressLine2, buyer.city, buyer.pincode]} /></dd>
        </>
      )}
      {/* Handed over at the shop, nothing is shipped: our own name as the ship-to says nothing (W13). */}
      {shipTo === null || shipTo.name === i.issuer?.legalName ? null : (
        <><dt>{t('sales.invoice.shipTo')}</dt><dd>{shipTo.name}, {shipTo.address === '' ? null : <><Pii value={shipTo.address} />, </>}{stateName(shipTo.stateCode) ?? shipTo.stateCode}</dd></>
      )}
    </dl>
  );
}

function Other({ i }: { i: Invoice }) {
  const { issuer } = i;
  return (
    <dl className="admin-facts" aria-label={t('sales.invoice.otherInfo')}>
      {i.agent === null ? null : <><dt>{t('sales.agent')}</dt><dd>{i.agent.name}</dd></>}
      <dt>{t('sales.invoice.notes')}</dt><dd>{i.notes ?? t('sales.noNotes')}</dd>
      {issuer === null ? null : (
        <>
          <dt>{t('sales.invoice.issuer')}</dt>
          <dd>{issuer.legalName}, {issuer.gstin}, {[issuer.addressLine1, issuer.addressLine2, issuer.city, issuer.pincode].filter(Boolean).join(', ')}</dd>
        </>
      )}
    </dl>
  );
}

export default function InvoicePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { permissions } = useMe();
  const mayWrite = permissions.includes('invoices:write');
  const mayCancel = permissions.includes('invoices:cancel');
  const q = useApiQuery(getInvoice, { id });
  useCrumb(q.data === undefined ? null : q.data.number ?? t('sales.draft'));
  const again = [getInvoice, listInvoices];
  const post = useApiMutation(postInvoice, { invalidates: again });
  const override = useApiMutation(requestInvoiceOverride, { invalidates: again });
  const cancel = useApiMutation(cancelInvoice, { invalidates: again });
  // A deleted record is gone: refetching it would be a 404, so only the list is refreshed (the same rule as quotes and orders).
  const remove = useApiMutation(deleteInvoice, { invalidates: [listInvoices] });
  const [dialog, setDialog] = useState<Dialogs>(null);
  const invoice = q.data;
  const payment = useInvoicePayment(invoice, q);

  // A failed background refresh keeps what's loaded, so an open dialog keeps what's typed.
  if (invoice === undefined && q.error !== null) return <Missing back={<p><Link href="/sales/invoices">{t('sales.back')}</Link></p>} text={t('sales.missing')} error={q.error} retry={q.refetch} />;
  if (invoice === undefined) return <p>{t('loading')}</p>;
  const open = (which: Exclude<Dialogs, null>) => () => setDialog(which);
  const shut = (isOpen: boolean) => { if (!isOpen) setDialog(null); };
  const worked = invoice.status !== 'draft';
  // A draft's figures are the server's, worked out on read; its note says why there are none yet (RAD-277).
  const figures = worked || invoice.note === null;

  return (
    <>
      <FormView
        actions={(
          <>
            {invoice.status !== 'draft' ? <PrintButtons contract={printInvoice} id={id} /> : null}
            {invoice.status === 'posted' && invoice.number !== null ? <SendInvoice invoice={{ id, number: invoice.number }} total={invoice.total} /> : null}
            {mayWrite && invoice.status === 'draft' ? (
              <>
                <Link className="kit-button" href={`/sales/invoices/${id}/edit`}>{t('sales.edit')}</Link>
                <button type="button" className="kit-button kit-button-primary" onClick={open('post')}>{t('sales.invoice.post')}</button>
              </>
            ) : null}
            {payment.button}
          </>
        )}
        more={[
          mayWrite && invoice.status === 'draft' ? { label: t('sales.delete'), onSelect: open('delete') } : null,
          permissions.includes('credit_notes:write') && invoice.status === 'posted' ? { label: t('sales.invoice.creditNote'), href: `/sales/credit-notes/new?invoiceId=${id}` } : null,
          permissions.includes('credit_notes:write') && invoice.paymentStatus === 'paid' ? { label: t('sales.invoice.return'), href: `/sales/credit-notes/new?invoiceId=${id}&return=1` } : null,
          mayCancel && invoice.status === 'posted' ? { label: t('sales.invoice.cancel'), onSelect: open('cancel') } : null,
        ].filter((x) => x !== null)}
        badge={t(`sales.invoice.status.${invoice.status}`)}
        status={<StatusBar label={t('sales.status.step')} steps={invoiceSteps(invoice.status)} current={invoice.status} />}
        linked={(
          <>
          {invoice.paymentStatus === null ? null : <PaymentBadge status={invoice.paymentStatus} />}
          <CreditedBadge credited={invoice.credited} full={invoice.fullyCredited} />
          {worked ? <JournalButton table="invoices" id={id} /> : null}
          <RelatedRecords label={t('sales.related')} links={[
            ...[...new Map(invoice.deliveries.map((d) => [d.orderId, d.orderNumber]))].map(([orderId, number]) =>
              ({ label: t('sales.invoice.related.order', { number }), href: `/sales/orders/${orderId}` })),
            ...invoice.deliveries.map((d) => ({ label: t('sales.invoice.related.delivery', { number: d.number }), href: `/sales/deliveries/${d.id}` })),
            ...invoice.creditNotes.map((n) => ({ label: t('sales.invoice.related.creditNote', { number: n.number }), href: `/sales/credit-notes/${n.id}` })),
            ...invoice.receipts.map((r) => ({ label: t('sales.invoice.related.receipt', { number: r.number }), href: `/accounts/payments/${r.id}` })),
          ]} />
          <CountCards label={t('sales.counts')} cards={[
            { label: t('sales.count.lines'), value: String(invoice.lines.length) },
            ...(figures ? [{ label: t(worked ? 'sales.invoice.total' : 'sales.invoice.draftTotal'), value: formatMoney(invoice.total) }] : []),
            ...(payment.due === null ? [] : [{ label: t('sales.invoice.due'), value: formatMoney(payment.due) }]),
          ]} />
          </>
        )}
        title={invoice.number === null ? t('sales.invoice.title.draft') : t('sales.invoice.title', { number: invoice.number })}
        fields={<Facts i={invoice} />} tabsLabel={t('sales.lines')}
        tabs={[
          { key: 'lines', label: t('sales.lines'), content: <><Lines i={invoice} />{worked ? null : invoice.note === null ? <p className="admin-notice">{t('sales.invoice.draftAmounts')}</p> : <AmountsNote text={invoice.note} />}{figures ? <Totals i={invoice} /> : null}</> },
          { key: 'other', label: t('sales.invoice.otherInfo'), content: <Other i={invoice} /> },
        ]} />

      {payment.dialog}

      <OverrideConfirm open={dialog === 'post'} onOpenChange={shut} title={t('sales.invoice.post.title')} body={t('sales.invoice.post.body')}
        action={t('sales.invoice.post')} messages={INVOICE_MESSAGES} customerHref={permissions.includes('parties:write') ? `/admin/parties/${invoice.partyId}` : null} overrideBody={t('sales.invoice.override.body')} overrideAction={t('sales.invoice.override')}
        onConfirm={async () => {
          const done = await post.submit({ id });
          return t('sales.invoice.posted', { number: done.number, total: formatMoney(done.total) });
        }}
        onAskOverride={async () => { await override.submit({ id }); return t('sales.invoice.overridden'); }} />

      <ConfirmDialog open={dialog === 'delete'} onOpenChange={shut} messages={SALES_MESSAGES} title={t('sales.invoice.delete.title')}
        body={t('sales.invoice.delete.body')} action={t('sales.delete')} keep done={t('sales.invoice.deleted')}
        onConfirm={async () => { await remove.submit({ id }); router.push('/sales/invoices'); }} />

      <FormDialog open={dialog === 'cancel'} onOpenChange={shut} title={t('sales.invoice.cancel.title', { number: invoice.number ?? '' })}
        description={t('sales.invoice.cancel.body')} schema={cancelSchema} defaultValues={{ businessDate: indiaDate(new Date()), reason: '' }}
        messages={INVOICE_CANCEL_MESSAGES} keep cancel={t('kit.reason.keep')} action={t('sales.invoice.cancel')}
        onSubmit={async (v) => { await cancel.submit({ id, ...v }); setDialog(null); later(t('sales.invoice.cancelled')); }}>
        <TextField name="businessDate" label={t('sales.invoice.cancel.date')} type="date"
          hint={invoice.deliveries.length === 0 ? undefined : t('sales.invoice.cancel.again')} />
        <TextAreaField name="reason" label={t('sales.reason')} />
      </FormDialog>
    </>
  );
}
