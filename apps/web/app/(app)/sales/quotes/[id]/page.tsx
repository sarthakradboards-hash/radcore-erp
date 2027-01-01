'use client';
// One quote, on the sales form (RAD-221, RAD-222): a draft is edited, sent (it draws its number then) or deleted; a sent
// quote is confirmed, which makes its order and confirms it, or closed as declined or expired. The quote and the order stay
// two records; sales:write does all of it and the server says whether it still may.
import { formatDate, formatMoment, indiaDate, stateName } from '@radcore/lib-common';
import {
  acceptQuote, closeQuote, confirmOrder, deleteQuote, emailQuote, getOrder, getQuote, listOrders, listQuotes, printQuote, requestOrderOverride, sendQuote,
} from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useRef, useState } from 'react';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { RadioField } from '../../../../../components/ui/form/fields.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { FormView } from '../../../../../components/ui/record/form-view.tsx';
import { Missing, RelatedRecords, StatusBar } from '../../../../../components/ui/record/record.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../../lib/i18n/index.ts';
import { ConfirmDialog } from '../../../admin/shared.tsx';
import { OverrideConfirm } from '../../override-confirm.tsx';
import { AmountsSummary, LinesTable, SALES_MESSAGES, useNoteStop } from '../../shared.tsx';
import { EMAIL_MESSAGES } from '../email-messages.ts';
import { isPast, quoteSteps } from '../../status.ts';
import { PrintButtons } from '../../print-buttons.tsx';
import { useCrumb } from '../../../../../components/shell/crumb.ts';

const closeSchema = closeQuote.input.pick({ outcome: true });
type Dialogs = 'send' | 'email' | 'confirm' | 'close' | 'delete' | null;

export default function QuotePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const permissions = useMe().permissions;
  const mayWrite = permissions.includes('sales:write');
  const q = useApiQuery(getQuote, { id });
  useCrumb(q.data === undefined ? null : q.data.number ?? t('sales.draft'));
  const again = [getQuote, listQuotes];
  const send = useApiMutation(sendQuote, { invalidates: again });
  const email = useApiMutation(emailQuote);
  const accept = useApiMutation(acceptQuote, { invalidates: [...again, listOrders] });
  const confirm = useApiMutation(confirmOrder, { invalidates: [getOrder, listOrders] });
  const override = useApiMutation(requestOrderOverride, { invalidates: [getOrder] });
  // The order this dialog made, kept so a retry confirms it rather than accepting twice, and closing the dialog goes to it.
  const made = useRef('');
  const close = useApiMutation(closeQuote, { invalidates: again });
  // A deleted record is gone: refetching it would be a 404, so only the list is refreshed (e2e-2 on #278).
  const remove = useApiMutation(deleteQuote, { invalidates: [listQuotes] });
  const [dialog, setDialog] = useState<Dialogs>(null);
  const quote = q.data;
  const order = useApiQuery(getOrder, { id: quote?.orderId ?? '' }, { enabled: typeof quote?.orderId === 'string' }).data;

  const noRate = useNoteStop(quote?.amounts.note ?? null);
  if (q.error !== null) return <Missing back={<p><Link href="/sales/quotes">{t('sales.back')}</Link></p>} text={t('sales.missing')} error={q.error} retry={q.refetch} />;
  if (quote === undefined) return <p>{t('loading')}</p>;
  const links = [
    ...(quote.leadId !== null && permissions.includes('leads:read') ? [{ label: t('sales.quote.lead'), href: `/crm/leads/${quote.leadId}` }] : []),
    ...(quote.orderId === null ? [] : [{ label: t('sales.quote.order'), href: `/sales/orders/${quote.orderId}` }]),
  ];
  const open = (which: Exclude<Dialogs, null>) => () => { if (which !== 'send' || !noRate.stop()) setDialog(which); };
  const shut = (isOpen: boolean) => {
    if (isOpen) return;
    setDialog(null);
    if (made.current !== '') router.push(`/sales/orders/${made.current}`);
  };
  const orderId = async () => quote.orderId ?? (made.current ||= (await accept.submit({ id, businessDate: indiaDate(new Date()) })).orderId);
  // An accepted quote whose order is still a draft says so, and is confirmed from here (RAD-278).
  const waiting = quote.status === 'accepted' && order?.status === 'draft';
  const expired = quote.status === 'sent' && isPast(quote.validUntil);
  // An accepted quote shows Sales Order only once its order is confirmed.
  const at = quote.status !== 'accepted' ? quote.status : order === undefined || order.status === 'draft' ? 'sent' : 'confirmed';

  return (
    <>
      {noRate.alert}
      <FormView
        actions={(
          <>
            <PrintButtons contract={printQuote} id={id} />
            {mayWrite && quote.status === 'draft' ? (
              <>
                <Link className="kit-button" href={`/sales/quotes/${id}/edit`}>{t('sales.edit')}</Link>
                <button type="button" className="kit-button kit-button-primary" onClick={open('send')}>{t('sales.quote.send')}</button>
              </>
            ) : null}
            {mayWrite && (quote.status === 'sent' || quote.status === 'accepted') ? (
              <button type="button" className="kit-button" onClick={open('email')}>{t('sales.quote.email')}</button>
            ) : null}
            {mayWrite && (quote.status === 'sent' || waiting)
              ? <button type="button" className="kit-button kit-button-primary" onClick={open('confirm')}>{t('sales.order.confirm')}</button> : null}
          </>
        )}
        more={[
          mayWrite && quote.status === 'draft' ? { label: t('sales.delete'), onSelect: open('delete') } : null,
          mayWrite && quote.status === 'sent' ? { label: t('sales.quote.close'), onSelect: open('close') } : null,
        ].filter((x) => x !== null)}
        badge={waiting ? t('sales.quote.status.waiting') : t(`sales.quote.status.${quote.status}` as MessageKey)}
        status={<StatusBar label={t('sales.status.step')} steps={quoteSteps(quote.status)} current={at} />}
        linked={links.length === 0 ? undefined : <RelatedRecords label={t('sales.related')} links={links} />}
        title={quote.number === null ? t('sales.quote.title.draft') : t('sales.quote.title', { number: quote.number })}
        fields={(<>
          {expired ? <p className="admin-notice">{t('sales.quote.expired.warn')}</p> : null}
          <dl className="admin-facts" aria-label={t('sales.facts')}>
            <dt>{t('sales.party')}</dt><dd>{quote.partyName}</dd>
            <dt>{t('sales.date')}</dt><dd>{formatDate(quote.businessDate)}</dd>
            {quote.amounts.placeOfSupply === null ? null : <><dt>{t('sales.amounts.placeOfSupply')}</dt><dd>{stateName(quote.amounts.placeOfSupply) ?? quote.amounts.placeOfSupply}</dd></>}
            <dt>{t('sales.quote.validUntil')}</dt><dd>{quote.validUntil === null ? t('sales.quote.noValidUntil') : formatDate(quote.validUntil)}</dd>
            {quote.emailedAt === null ? null : <><dt>{t('sales.quote.emailedOn')}</dt><dd>{t('sales.quote.emailedBy',
              { when: formatMoment(quote.emailedAt), who: quote.emailedBy?.displayName ?? t('sales.quote.emailedSomeone') })}</dd></>}
            <dt>{t('sales.notes')}</dt><dd>{quote.notes ?? t('sales.noNotes')}</dd>
          </dl>
        </>)}
        tabsLabel={t('sales.lines')}
        tabs={[{ key: 'lines', label: t('sales.lines'), content: <><LinesTable number={quote.number} lines={quote.lines} texts={quote.texts} /><AmountsSummary number={quote.number} amounts={quote.amounts} /></> }]} />

      <ConfirmDialog open={dialog === 'send'} onOpenChange={shut} messages={SALES_MESSAGES} title={t('sales.quote.send.title')}
        body={t('sales.quote.send.body')} action={t('sales.quote.send')} done=""
        onConfirm={async () => t('sales.quote.sent', { number: (await send.submit({ id })).number })} />
      <ConfirmDialog open={dialog === 'email'} onOpenChange={shut} messages={EMAIL_MESSAGES} title={t('sales.quote.email.title')}
        body={t('sales.quote.email.body', { name: quote.partyName })} action={t('sales.quote.email')} done={t('sales.quote.email.queued', { number: quote.number ?? '' })}
        onConfirm={async () => { await email.submit({ id }); }} />
      <ConfirmDialog open={dialog === 'delete'} onOpenChange={shut} messages={SALES_MESSAGES} title={t('sales.quote.delete.title')}
        body={t('sales.quote.delete.body')} action={t('sales.delete')} keep done={t('sales.quote.deleted')}
        onConfirm={async () => { await remove.submit({ id }); router.push('/sales/quotes'); }} />

      <OverrideConfirm waiting={order?.override === 'pending'} open={dialog === 'confirm'} onOpenChange={shut} title={t('sales.order.confirm.title')} body={expired ? `${t('sales.quote.expired.warn')} ${t('sales.order.confirm.body')}` : t('sales.order.confirm.body')}
        action={t('sales.order.confirm')} overrideBody={t('sales.order.override.body')} overrideAction={t('sales.order.override')}
        onConfirm={async () => t('sales.order.confirmed', { number: (await confirm.submit({ id: await orderId() })).number })}
        onAskOverride={async () => { await override.submit({ id: await orderId() }); return t('sales.order.overridden'); }} />

      <FormDialog open={dialog === 'close'} onOpenChange={shut} title={t('sales.quote.close.title')} schema={closeSchema}
        defaultValues={{ outcome: 'declined' }} messages={SALES_MESSAGES} cancel={t('sales.cancel')} action={t('sales.quote.close')}
        onSubmit={async (v) => { await close.submit({ id, ...v }); setDialog(null); later(t('sales.quote.closed')); }}>
        <RadioField name="outcome" label={t('sales.quote.close.outcome')} options={[
          { value: 'declined', label: t('sales.quote.declined') }, { value: 'expired', label: t('sales.quote.expired') },
        ]} />
      </FormDialog>
    </>
  );
}
