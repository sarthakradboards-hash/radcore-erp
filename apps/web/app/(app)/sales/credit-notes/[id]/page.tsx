'use client';
// One credit note (RAD-125 on RAD-114's contract), in the record layout: where it is (the status bar), the invoice it credits
// (a related-record button), its facts (kind, reason, a counter refund, whether it is late), its lines with the GST the
// server worked out, and its totals. A draft isn't edited: it is sent for approval (someone else with credit_notes:approve
// decides, and approving posts it, applies it to its invoice and pays any refund) or deleted. A posted note is cancelled with
// a date and a reason under credit_notes:cancel, refused while it is applied or refunded.
import { getOpeningDocument } from '@radcore/lib-accounts/contract';
import { dateString, dec, formatDate, formatMoney, indiaDate, isMasked } from '@radcore/lib-common';
import { cancelCreditNote, deleteCreditNote, getCreditNote, listCreditNotes, requestCreditNoteApproval } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { useCrumb } from '../../../../../components/shell/crumb.ts';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { FormView } from '../../../../../components/ui/record/form-view.tsx';
import { TextAreaField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { Pii } from '../../../../../components/ui/masked.tsx';
import { CountCards, Missing, RelatedRecords, StatusBar } from '../../../../../components/ui/record/record.tsx';
import { Table } from '../../../../../components/ui/table/table.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { asQuantity } from '../../../admin/decimal.ts';
import { ConfirmDialog } from '../../../admin/shared.tsx';
import { PlaceName } from '../../deliveries/shared.tsx';
import { useMoneyAccounts } from '../../money-accounts.ts';
import { JournalButton } from '../../../payment-status.tsx';
import { AmountsSummary } from '../../shared.tsx';
import { creditSteps } from '../../status.ts';
import { CREDIT_CANCEL_MESSAGES, CREDIT_MESSAGES, type CreditNote } from '../shared.tsx';
import { Applications } from './applications.tsx';

const cancelSchema = z.object({ businessDate: dateString(), reason: cancelCreditNote.input.shape.reason });
type Dialogs = 'send' | 'cancel' | 'delete' | null;

const money = (x: string | null) => (x === null ? '' : formatMoney(x));

function Lines({ c }: { c: CreditNote }) {
  const goods = c.kind === 'goods';
  return (
    <Table caption={c.number === null ? t('sales.lines') : t('sales.lines.of', { number: c.number })} rows={c.lines} rowKey={(l) => l.id} stack columns={[
      { header: t('sales.line.item'), cell: (l) => <span>{l.name} ({l.sku}){l.conditions.length === 0 ? null
        : <small> {l.conditions.map((c) => `${c.serialNo}: ${t(`stock.adjustment.condition.${c.condition}`)}`).join(', ')}</small>}</span> },
      goods && { header: t('sales.credit.col.qty'), numeric: true, cell: (l) => l.qty === null ? '' : asQuantity(l.qty) },
      { header: t('sales.credit.col.taxable'), numeric: true, cell: (l) => money(l.taxable) },
      { header: t('sales.amounts.cgst'), numeric: true, cell: (l) => money(l.cgst) },
      { header: t('sales.amounts.sgst'), numeric: true, cell: (l) => money(l.sgst) },
      { header: t('sales.amounts.igst'), numeric: true, cell: (l) => money(l.igst) },
      { header: t('sales.amounts.lineTotal'), numeric: true, cell: (l) => money(l.lineTotal) },
      goods && { header: t('sales.credit.col.cost'), numeric: true, cell: (l) => l.cost === null ? '' : isMasked(l.cost) ? <Pii value={l.cost} /> : formatMoney(l.cost) },
    ]} />
  );
}

export default function CreditNotePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { permissions } = useMe();
  const mayWrite = permissions.includes('credit_notes:write');
  const mayCancel = permissions.includes('credit_notes:cancel');
  const q = useApiQuery(getCreditNote, { id });
  useCrumb(q.data === undefined ? null : q.data.number ?? t('sales.draft'));
  const accounts = useMoneyAccounts();
  const again = [getCreditNote, listCreditNotes];
  const send = useApiMutation(requestCreditNoteApproval, { invalidates: again });
  const cancel = useApiMutation(cancelCreditNote, { invalidates: again });
  // A deleted record is gone: refetching it would be a 404, so only the list is refreshed.
  const remove = useApiMutation(deleteCreditNote, { invalidates: [listCreditNotes] });
  const [dialog, setDialog] = useState<Dialogs>(null);
  const note = q.data;
  // Vyapar's number is on the opening document, read under reports:read.
  const openingId = note?.openingInvoiceId ?? null;
  const mayRead = permissions.includes('reports:read');
  const opening = useApiQuery(getOpeningDocument, { type: 'invoice', id: openingId ?? '' }, { enabled: openingId !== null && mayRead }).data;
  const openingText = opening === undefined ? t('sales.credit.opening.invoice.unread') : t('sales.credit.opening.invoice', { number: opening.number });
  const openingHref = openingId === null || !mayRead ? null : `/accounts/vyapar/documents/invoice/${openingId}`;

  if (q.error !== null) return <Missing back={<p><Link href="/sales/credit-notes">{t('sales.back')}</Link></p>} text={t('sales.missing')} error={q.error} retry={q.refetch} />;
  if (note === undefined) return <p>{t('loading')}</p>;
  const open = (which: Exclude<Dialogs, null>) => () => setDialog(which);
  const shut = (isOpen: boolean) => { if (!isOpen) setDialog(null); };
  const worked = note.status !== 'draft';

  const account = note.refund === null || !Array.isArray(accounts) ? undefined : accounts.find((a) => a.value === note.refund!.accountId);
  // Money back for the whole note leaves no invoice to set it against: that isn't a failure (B4).
  // A cancelled refund payment leaves the note unrefunded, which a reader of payments is told.
  const refunded = note.status === 'posted' && note.refund !== null && dec(note.refund.amount).eq(note.total)
    && (!permissions.includes('payments:read') || note.refunds.length > 0)
    ? t(account?.cash ? 'sales.credit.apps.refunded.cash' : 'sales.credit.apps.refunded', { amount: formatMoney(note.refund.amount) }) : undefined;

  return (
    <>
      <FormView
        actions={(
          <>
            {mayWrite && note.status === 'draft' && note.approval === 'none' ? <button type="button" className="kit-button kit-button-primary" onClick={open('send')}>{t('sales.credit.send')}</button> : null}
            {mayCancel && note.status === 'posted' ? <button type="button" className="kit-button" onClick={open('cancel')}>{t('sales.credit.cancel')}</button> : null}
          </>
        )}
        more={mayWrite && note.status === 'draft' && note.approval !== 'pending' ? [{ label: t('sales.delete'), onSelect: open('delete') }] : []}
        status={<StatusBar label={t('sales.status.step')} steps={creditSteps(note.status)} current={note.status} />}
        linked={(
          <>
            {worked ? <JournalButton table="credit_notes" id={id} /> : null}
            <RelatedRecords label={t('sales.related')} links={[
              ...(note.invoiceId !== null ? [{ label: t('sales.credit.invoice'), href: `/sales/invoices/${note.invoiceId}` }]
                : openingHref === null ? [] : [{ label: openingText, href: openingHref }]),
              ...note.refunds.map((r) => ({ href: `/accounts/payments/${r.id}`, label: account === undefined
                ? t('sales.credit.related.refund', { number: r.number }) : t('sales.credit.related.refund.from', { number: r.number, account: account.label }) })),
            ]} />
            <CountCards label={t('sales.counts')} cards={[
              { label: t('sales.count.lines'), value: String(note.lines.length) },
              { label: t('sales.amounts.total'), value: formatMoney(note.total) },
            ]} />
          </>
        )}
        title={note.number === null ? t('sales.credit.title.draft') : t('sales.credit.title', { number: note.number })}
        fields={(
          <dl className="admin-facts" aria-label={t('sales.facts')}>
            <dt>{t('sales.party')}</dt><dd>{note.partyName}</dd>
            {openingId === null ? null : <><dt>{t('sales.credit.invoice')}</dt><dd>{openingText}</dd></>}
            <dt>{t('sales.date')}</dt><dd>{formatDate(note.businessDate)}</dd>
            <dt>{t('sales.credit.kind')}</dt><dd>{t(`sales.credit.kind.${note.kind}`)}</dd>
            {note.locationId === null ? null : <><dt>{t('sales.credit.place')}</dt><dd><PlaceName id={note.locationId} /></dd></>}
            <dt>{t('sales.credit.reason')}</dt><dd>{note.reason}</dd>
            <dt>{t('sales.credit.refund')}</dt>
            <dd>{note.refund === null ? t('sales.credit.refund.none') : t(worked ? 'sales.credit.refund.paid' : 'sales.credit.refund.amount', { amount: formatMoney(note.refund.amount) })}</dd>
            {note.late ? <><dt>{t('sales.credit.late')}</dt><dd>{t('sales.credit.late.yes')}</dd></> : null}
          </dl>
        )}
        tabsLabel={t('sales.lines')}
        tabs={[{ key: 'lines', label: t('sales.lines'), content: (
          <>
            <Lines c={note} />
            {worked ? (
              <AmountsSummary number={note.number} amounts={{ placeOfSupply: null, taxable: note.taxable, cgst: note.cgst, sgst: note.sgst, igst: note.igst,
                roundOff: note.roundOff, total: note.total, note: null }} />
            ) : <p>{t('sales.invoice.notPosted')}</p>}
            {worked ? <Applications applications={note.applications} opening={openingId !== null} mayRead={mayRead} refunded={refunded} /> : null}
            {note.status === 'draft' ? <p>{t('sales.credit.draftNote')}</p> : null}
            {note.status === 'draft' && note.approval === 'pending' ? <p className="admin-notice">{t('sales.credit.pending')}</p> : null}
          </>
        ) }]} />

      {/* A note has no edit page: an old draft with no conditions is made again (D-059). */}
      <ConfirmDialog open={dialog === 'send'} onOpenChange={shut} messages={{ ...CREDIT_MESSAGES, condition_required: t('sales.credit.send.condition') }} title={t('sales.credit.send.title')}
        body={t('sales.credit.send.body')} action={t('sales.credit.send')} done={t('sales.credit.sent')}
        onConfirm={async () => { await send.submit({ id }); }} />

      <ConfirmDialog open={dialog === 'delete'} onOpenChange={shut} messages={CREDIT_MESSAGES} title={t('sales.credit.delete.title')}
        body={t('sales.credit.delete.body')} action={t('sales.delete')} keep done={t('sales.credit.deleted')}
        onConfirm={async () => { await remove.submit({ id }); router.push('/sales/credit-notes'); }} />

      <FormDialog open={dialog === 'cancel'} onOpenChange={shut} title={t('sales.credit.cancel.title', { number: note.number ?? '' })}
        description={t('sales.credit.cancel.body')} schema={cancelSchema} defaultValues={{ businessDate: indiaDate(new Date()), reason: '' }}
        messages={CREDIT_CANCEL_MESSAGES} keep cancel={t('kit.reason.keep')} action={t('sales.credit.cancel')}
        onSubmit={async (v) => { await cancel.submit({ id, ...v }); setDialog(null); later(t('sales.credit.cancelled')); }}>
        <TextField name="businessDate" label={t('sales.credit.cancel.date')} type="date" />
        <TextAreaField name="reason" label={t('sales.reason')} />
      </FormDialog>
    </>
  );
}
