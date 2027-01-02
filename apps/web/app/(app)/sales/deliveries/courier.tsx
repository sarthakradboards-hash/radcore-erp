'use client';
// A delivery's courier and tracking number (RAD-244): shown, and added, corrected or removed under deliveries:write until
// the delivery is cancelled, posted or not. Once a tracking number is saved, the tracking message can be sent by WhatsApp:
// the person types the number there; nothing is read from the customer's record or recorded as sent.
import { dateString, formatDate } from '@radcore/lib-common';
import { getDelivery, getOrder, listDeliveries, listOrders, setDeliveryCourier } from '@radcore/lib-sales/contract';
import { useRef, useState } from 'react';
import { z } from 'zod';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { TextField } from '../../../../components/ui/form/fields.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { useApiMutation } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { ConfirmDialog } from '../../admin/shared.tsx';
import { SALES_MESSAGES } from '../shared.tsx';
import { WhatsappSend } from '../whatsapp-send.tsx';
import { COURIER_MESSAGES, type DeliveryRow } from './shared.tsx';

type Courier = NonNullable<DeliveryRow['courier']>;

export const courierText = (c: Courier) => {
  const courier = c.trackingNumber === null ? c.name : t('sales.courier.text', { name: c.name, tracking: c.trackingNumber });
  return c.deliveredOn === null ? courier : t('sales.courier.deliveredOn.text', { courier, date: formatDate(c.deliveredOn) });
};

const schema = z.object({
  name: setDeliveryCourier.input.shape.courier.unwrap().shape.name,
  // The box is shown on a posted delivery only; without it nothing is sent, and what's there stays.
  deliveredOn: z.union([z.literal('').transform(() => null), dateString()]).optional(),
  trackingNumber: z.string().trim().max(60, t('sales.courier.tracking.long')).transform((s) => (s === '' ? null : s)),
});

export function CourierSection({ id, number, courier, status, mayWrite, handedOver }: {
  handedOver: boolean; id: string; number: string | null; courier: Courier | null; status: DeliveryRow['status']; mayWrite: boolean;
}) {
  const save = useApiMutation(setDeliveryCourier, { invalidates: [getDelivery, listDeliveries, getOrder, listOrders] });
  const [dialog, setDialog] = useState<'edit' | 'remove' | null>(null);
  const shut = (isOpen: boolean) => { if (!isOpen) setDialog(null); };
  const change = mayWrite && status !== 'cancelled';
  const heading = useRef<HTMLHeadingElement>(null);
  if (courier === null && (!change || handedOver)) return null;
  return (
    <section aria-labelledby="courier-title">
      <h2 id="courier-title" ref={heading} tabIndex={-1}>{t('sales.courier')}</h2>
      {/* record-note wraps a long unbroken tracking number at 320 px */}
      <p className="record-note">{courier === null ? t('sales.courier.none') : courierText(courier)}</p>
      {change ? (
        <div className="kit-actions">
          <button type="button" className="kit-button" onClick={() => setDialog('edit')}>{t(courier === null ? 'sales.courier.add' : 'sales.courier.change')}</button>
          {courier === null ? null : <button type="button" className="kit-button" onClick={() => setDialog('remove')}>{t('sales.courier.remove')}</button>}
        </div>
      ) : null}
      {status !== 'cancelled' && courier !== null && courier.trackingNumber !== null ? (
        // Keyed by what it says, so a corrected number drops a link already made.
        <WhatsappSend key={courierText(courier)} title={t('sales.courier.wa.title')} phone="" failed={() => t('sales.courier.wa.err')}
          text={async () => t(number === null ? 'sales.courier.wa.text.draft' : 'sales.courier.wa.text',
            { number: number ?? '', name: courier.name, tracking: courier.trackingNumber ?? '' })} />
      ) : null}

      <FormDialog open={dialog === 'edit'} onOpenChange={shut} title={t(courier === null ? 'sales.courier.add' : 'sales.courier.change')}
        schema={schema} defaultValues={{ name: courier?.name ?? '', trackingNumber: courier?.trackingNumber ?? '', ...(status === 'posted' ? { deliveredOn: courier?.deliveredOn ?? '' } : {}) }}
        messages={COURIER_MESSAGES} cancel={t('sales.cancel')} action={t('sales.courier.save')}
        onSubmit={async (v) => { await save.submit({ id, courier: v }); setDialog(null); later(t('sales.courier.saved')); }}>
        <TextField name="name" label={t('sales.courier.name')} />
        <TextField name="trackingNumber" label={t('sales.courier.tracking')} />
        {status === 'posted' ? <TextField name="deliveredOn" type="date" label={t('sales.courier.deliveredOn')} /> : null}
      </FormDialog>

      <ConfirmDialog open={dialog === 'remove'} onOpenChange={shut} messages={SALES_MESSAGES} title={t('sales.courier.remove')}
        body={t('sales.courier.remove.body')} action={t('sales.courier.remove')} keep done={t('sales.courier.removed')}
        onConfirm={async () => {
          await save.submit({ id, courier: null });
          // Its button is gone: after the dialog has let go of focus, to the section's heading.
          setTimeout(() => heading.current?.focus(), 0);
        }} />
    </section>
  );
}
