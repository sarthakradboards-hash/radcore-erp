'use client';
// One delivery return (RAD-125 on RAD-112's contracts), in the record layout: where it is (the status bar), the delivery it
// takes goods back from (a related-record button), its facts and its lines. A draft is posted (the goods come back into the
// batches they left with) or deleted; a posted return is cancelled with a date and a reason under deliveries:cancel. A
// return never needs an override: it only takes goods back.
import { dateString, formatDate, indiaDate } from '@radcore/lib-common';
import {
  cancelDeliveryReturn, deleteDeliveryReturn, getDelivery, getDeliveryReturn, listBookings, listDeliveryReturns, postDeliveryReturn,
} from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRouter } from '../../../../../components/ui/page-router.ts';
import { useState } from 'react';
import { z } from 'zod';
import { useCrumb } from '../../../../../components/shell/crumb.ts';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { FormView } from '../../../../../components/ui/record/form-view.tsx';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { TextAreaField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { CountCards, Missing, RelatedRecords, StatusBar } from '../../../../../components/ui/record/record.tsx';
import { useApiList, useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ConfirmDialog } from '../../../admin/shared.tsx';
import { SALES_MESSAGES } from '../../shared.tsx';
import { returnSteps } from '../../status.ts';
import { DocumentLines, PlaceName, RETURN_CANCEL_MESSAGES, RETURN_MESSAGES } from '../../deliveries/shared.tsx';

const cancelSchema = z.object({ businessDate: dateString(), reason: cancelDeliveryReturn.input.shape.reason });
type Dialogs = 'post' | 'cancel' | 'delete' | null;
// This window has no date box, so a refused date keeps the server's own sentence, which names the day that works; and a
// missing reason is the return's own, not an order's closing short.
const POST_MESSAGES = Object.fromEntries(Object.entries(RETURN_MESSAGES).filter(([code]) => code !== 'date_before_source' && code !== 'reason_required'));

export default function DeliveryReturnPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { permissions } = useMe();
  const mayWrite = permissions.includes('deliveries:write');
  const mayCancel = permissions.includes('deliveries:cancel');
  const q = useApiQuery(getDeliveryReturn, { id });
  const again = [getDeliveryReturn, listDeliveryReturns];
  const post = useApiMutation(postDeliveryReturn, { invalidates: again });
  const cancel = useApiMutation(cancelDeliveryReturn, { invalidates: again });
  // A deleted record is gone: refetching it would be a 404, so only the list is refreshed.
  const remove = useApiMutation(deleteDeliveryReturn, { invalidates: [listDeliveryReturns] });
  const [dialog, setDialog] = useState<Dialogs>(null);
  const ret = q.data;
  useCrumb(ret === undefined ? null : ret.number ?? t('sales.draft'));
  // The booking a posted return put back (RAD-278): its order's, for one of the units that came back.
  const mayBook = permissions.includes('bookings:read') && ret?.status === 'posted';
  const orderId = useApiQuery(getDelivery, { id: ret?.deliveryId ?? '' }, { enabled: mayBook }).data?.orderId;
  const bookings = useApiList(listBookings, { filter: { orderId: orderId ?? '' } }, { enabled: orderId !== undefined });

  if (q.error !== null) return <Missing back={<p><Link href="/sales/delivery-returns">{t('sales.back')}</Link></p>} text={t('sales.missing')} error={q.error} retry={q.refetch} />;
  if (ret === undefined) return <p>{t('loading')}</p>;
  const open = (which: Exclude<Dialogs, null>) => () => setDialog(which);
  const shut = (isOpen: boolean) => { if (!isOpen) setDialog(null); };

  const back = new Set(ret.lines.flatMap((l) => l.serials));
  const reopened = bookings.items.filter((k) => k.status !== 'cancelled' && back.has(k.serialNo));

  return (
    <>
      <FormView
        actions={mayWrite && ret.status === 'draft' ? (
          <>
            <Link className="kit-button" href={`/sales/delivery-returns/${id}/edit`}>{t('sales.return.edit')}</Link>
            <button type="button" className="kit-button kit-button-primary" onClick={open('post')}>{t('sales.return.post')}</button>
          </>
        ) : null}
        more={[
          mayWrite && ret.status === 'draft' ? { label: t('sales.delete'), onSelect: open('delete') } : null,
          mayCancel && ret.status === 'posted' ? { label: t('sales.return.cancel'), onSelect: open('cancel') } : null,
        ].filter((x) => x !== null)}
        badge={t(`sales.return.status.${ret.status}`)}
        status={<StatusBar label={t('sales.status.step')} steps={returnSteps(ret.status)} current={ret.status} />}
        linked={(
          <>
            <RelatedRecords label={t('sales.related')} links={[
              { label: t('sales.return.delivery'), href: `/sales/deliveries/${ret.deliveryId}` },
              ...reopened.map((k) => ({ label: t('sales.order.booking', { number: k.number ?? '' }), href: `/sales/bookings/${k.id}` })),
            ]} />
            <CountCards label={t('sales.counts')} cards={[{ label: t('sales.count.lines'), value: String(ret.lines.length) }]} />
          </>
        )}
        title={ret.number === null ? t('sales.return.title.draft') : t('sales.return.title', { number: ret.number })}
        fields={(
          <dl className="admin-facts" aria-label={t('sales.facts')}>
            <dt>{t('sales.party')}</dt><dd>{ret.partyName}</dd>
            <dt>{t('sales.date')}</dt><dd>{formatDate(ret.businessDate)}</dd>
            <dt>{t('sales.return.place')}</dt><dd><PlaceName id={ret.locationId} /></dd>
            <dt>{t('sales.reason')}</dt><dd>{ret.reason ?? '—'}</dd>
            <dt>{t('sales.notes')}</dt><dd>{ret.notes ?? t('sales.noNotes')}</dd>
          </dl>
        )}
        tabsLabel={t('sales.lines')}
        tabs={[{ key: 'lines', label: t('sales.lines'), content: (
          <DocumentLines caption={ret.number === null ? t('sales.lines') : t('sales.lines.of', { number: ret.number })} lines={ret.lines} />
        ) }]} />

      <ConfirmDialog open={dialog === 'post'} onOpenChange={shut} messages={POST_MESSAGES} title={t('sales.return.post.title')}
        body={t('sales.return.post.body')} action={t('sales.return.post')} done=""
        onConfirm={async () => t('sales.return.posted', { number: (await post.submit({ id })).number })} />

      <ConfirmDialog open={dialog === 'delete'} onOpenChange={shut} messages={SALES_MESSAGES} title={t('sales.return.delete.title')}
        body={t('sales.return.delete.body')} action={t('sales.delete')} keep done={t('sales.return.deleted')}
        onConfirm={async () => { await remove.submit({ id }); router.push('/sales/delivery-returns'); }} />

      <FormDialog open={dialog === 'cancel'} onOpenChange={shut} title={t('sales.return.cancel.title', { number: ret.number ?? '' })}
        description={t('sales.return.cancel.body')} schema={cancelSchema} defaultValues={{ businessDate: indiaDate(new Date()), reason: '' }}
        messages={RETURN_CANCEL_MESSAGES} keep cancel={t('kit.reason.keep')} action={t('sales.return.cancel')}
        onSubmit={async (v) => { await cancel.submit({ id, ...v }); setDialog(null); later(t('sales.return.cancelled')); }}>
        <TextField name="businessDate" label={t('sales.delivery.cancel.date')} type="date" />
        <TextAreaField name="reason" label={t('sales.reason')} />
      </FormDialog>
    </>
  );
}
