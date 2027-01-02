'use client';
// Test rides (RAD-127 on RAD-117's contracts): those to come soonest first, then those past newest first, a page at a time. A ride is a record on a demo unit for a lead;
// bookings:write schedules one and records how it went, once. What an outcome may be (before its time only "called off") and
// whether it was recorded already are the server's to say; the screen words its refusal.
import { formatDate, formatMoment, indiaDate } from '@radcore/lib-common';
import { listTestRides, recordTestRide } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { SelectField, TextAreaField } from '../../../../components/ui/form/fields.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList, useApiMutation } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { OUTCOMES, RIDE_MESSAGES, type RideRow } from './shared.ts';

const shape = recordTestRide.input.shape;
const outcomeSchema = z.object({
  outcome: z.string().min(1, t('sales.ride.record.outcome.none')).pipe(shape.outcome),
  note: z.string().trim().transform((s) => (s === '' ? undefined : s)).pipe(shape.note),
});

// Before its time a ride can only be called off.
const toCome = (r: RideRow) => Date.parse(r.scheduledAt) > Date.now();
const rideNamed = (r: RideRow) => ({ unit: r.serialNo, when: formatMoment(r.scheduledAt) });

/** The dialog that records how a ride went, or calls off one still to come. */
function RecordOutcome({ ride, onClose }: { ride: RideRow; onClose: () => void }) {
  const record = useApiMutation(recordTestRide, { invalidates: [listTestRides] });
  return (
    <FormDialog onOpenChange={(open) => { if (!open) onClose(); }} title={t(toCome(ride) ? 'sales.ride.callOff.title' : 'sales.ride.record.title', rideNamed(ride))}
      description={t('sales.ride.record.body')} schema={outcomeSchema} defaultValues={{ outcome: toCome(ride) ? 'cancelled' : '', note: '' }} messages={RIDE_MESSAGES} cancel={t('sales.cancel')}
      action={t('sales.ride.record.save')} onSubmit={async (v) => {
        await record.submit({ id: ride.id, outcome: v.outcome, ...(v.note === undefined ? {} : { note: v.note }) });
        onClose();
        later(t('sales.ride.recorded'));
      }}>
      <SelectField name="outcome" label={t('sales.ride.record.outcome')} placeholder={t('sales.ride.record.outcome.none')}
        options={OUTCOMES.filter((o) => !toCome(ride) || o === 'cancelled').map((o) => ({ value: o, label: t(`sales.ride.outcome.${o}`) }))} />
      <TextAreaField name="note" label={t('sales.ride.record.note')} />
    </FormDialog>
  );
}

export default function TestRidesPage() {
  const mayWrite = useMe().permissions.includes('bookings:write');
  const upcoming = useApiList(listTestRides, { filter: { when: 'upcoming' } });
  const past = useApiList(listTestRides, { filter: { when: 'past' } });
  const [recording, setRecording] = useState<RideRow | null>(null);
  const columns: Column<RideRow>[] = [
    { id: 'when', header: t('sales.ride.col.when'), cell: (r) => formatMoment(r.scheduledAt) },
    { id: 'lead', header: t('sales.ride.col.lead'), cell: (r) => r.leadName ?? (r.leadAt === null ? t('sales.ride.lead.hidden')
      : t('sales.ride.form.lead.unnamed.dated', { date: formatDate(indiaDate(new Date(r.leadAt))) })) },
    { id: 'model', header: t('sales.ride.col.model'), cell: (r) => `${r.name} (${r.sku})` },
    { id: 'unit', header: t('sales.ride.col.unit'), cell: (r) => r.serialNo },
    { id: 'outcome', header: t('sales.ride.col.outcome'), cell: (r) => (r.outcome !== null ? t(`sales.ride.outcome.${r.outcome}`)
      : Date.parse(r.scheduledAt) < Date.now() ? t('sales.ride.outcome.overdue') : t('sales.ride.outcome.none')) },
    // Not plain text, so the table never offers to group by it.
    { id: 'note', header: t('sales.ride.col.note'), cell: (r) => <>{r.note}</> },
    ...(mayWrite ? [{ id: 'action', header: t('sales.ride.col.action'), cell: (r: RideRow) => (r.outcome === null ? (
      <button type="button" className="kit-button" aria-label={t(toCome(r) ? 'sales.ride.callOff.for' : 'sales.ride.record.for', rideNamed(r))} onClick={() => setRecording(r)}>
        {t(toCome(r) ? 'sales.ride.callOff' : 'sales.ride.record')}
      </button>
    ) : '') }] : []),
  ];
  return (
    <>
      <h1>{t('sales.rides.title')}</h1>
      <p>{t('sales.rides.intro')}</p>
      <div className="admin-toolbar">
        {mayWrite ? <Link className="kit-button kit-button-primary" href="/sales/test-rides/new">{t('sales.rides.new')}</Link> : null}
      </div>
      <DataTable caption={t('sales.rides.upcoming')} columns={columns} rowKey={(r) => r.id} list={upcoming} empty={t('sales.rides.upcoming.empty')} />
      <DataTable caption={t('sales.rides.past')} columns={columns} rowKey={(r) => r.id} list={past} empty={t('sales.rides.past.empty')} />
      {recording === null ? null : <RecordOutcome ride={recording} onClose={() => setRecording(null)} />}
    </>
  );
}
