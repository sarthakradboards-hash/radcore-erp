'use client';
// Who rode a franchise's vehicle away (D-054, RAD-278): recorded by our staff, as the franchise has no login.
import { formatDate, indiaDate, isMasked } from '@radcore/lib-common';
import { getServiceUnit, registerRider } from '@radcore/lib-service/contract';
import { useState } from 'react';
import type { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { TextField } from '../../../../../components/ui/form/fields.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { Pii } from '../../../../../components/ui/masked.tsx';
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';

type Unit = z.output<typeof getServiceUnit.output>;
const schema = registerRider.input.omit({ id: true });
const MESSAGES = { not_franchise_sale: t('stock.rider.err.not_franchise_sale'), rider_date: t('stock.rider.err.rider_date') };

// `forSerial` is intake's: the window names the vehicle, and the date starts empty, as today would start its warranty today.
export function Rider({ id, franchise, rider, onSaved, forSerial }: { id: string; franchise: boolean; rider: Unit['rider'];
  onSaved?: () => void; forSerial?: string }) {
  const mayRecord = useMe().permissions.includes('units:register');
  const [open, setOpen] = useState(false);
  const save = useApiMutation(registerRider, { invalidates: [getServiceUnit] });
  if (!franchise && rider === null) return null;
  // What the form opens with: a masked value is never put back into a field.
  const whole = (v: string | { masked: string } | undefined) => (v === undefined || isMasked(v) ? '' : v);
  return (
    <>
      <h3>{t('stock.rider.title')}</h3>
      {rider === null ? <p>{t('stock.rider.none')}</p> : (
        <dl className="admin-facts">
          <dt>{t('stock.rider.name')}</dt><dd><Pii value={rider.name} /></dd>
          <dt>{t('stock.rider.phone')}</dt><dd><Pii value={rider.phone} /></dd>
          <dt>{t('stock.rider.boughtOn')}</dt><dd><span className="kit-date">{formatDate(rider.boughtOn)}</span></dd>
        </dl>
      )}
      {!mayRecord || !franchise ? null : (
        <>
          <div className="kit-actions">
            <button type="button" className="kit-button" onClick={() => setOpen(true)}>{t(rider === null ? 'stock.rider.record' : 'stock.rider.change')}</button>
          </div>
          {/* Its submit must not reach a form this sits in (intake): React events bubble through the dialog's portal. */}
          <div onSubmit={(e) => e.stopPropagation()}>
          <FormDialog open={open} onOpenChange={setOpen} title={forSerial === undefined ? t(rider === null ? 'stock.rider.record' : 'stock.rider.change') : t('stock.rider.record.for', { serial: forSerial })} schema={schema}
            defaultValues={{ name: whole(rider?.name), phone: whole(rider?.phone), boughtOn: rider?.boughtOn ?? (forSerial === undefined ? indiaDate(new Date()) : '') }}
            messages={MESSAGES} cancel={t('admin.cancel')} action={t('stock.rider.save')}
            onSubmit={async (v) => { await save.submit({ id, ...v }); setOpen(false); later(t('stock.rider.saved')); onSaved?.(); }}>
            <TextField name="name" label={t('stock.rider.name')} autoComplete="off" />
            <TextField name="phone" label={t('stock.rider.phone')} type="tel" inputMode="tel" autoComplete="off" />
            <TextField name="boughtOn" label={t('stock.rider.boughtOn')} type="date" />
          </FormDialog>
          </div>
        </>
      )}
    </>
  );
}
