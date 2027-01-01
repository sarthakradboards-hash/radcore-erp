'use client';
// A person's own weekly off and leave days a year (D-090): what differs from the company's. employees:write changes them.
import { formatDate } from '@radcore/lib-common';
import { OWN_OFF, setLeaveDays, setWeeklyOff, timeOff } from '@radcore/lib-hr/contract';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { SelectField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../../../components/ui/table/data-table.tsx';
import { wholeList } from '../../../admin/workshop/shared.ts';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../../lib/i18n/index.ts';
import { HR_MESSAGES } from '../../shared.ts';

type Data = z.output<typeof timeOff.output>;
const day = (d: string | null) => t(`hr.timeOff.day.${d ?? 'none'}` as MessageKey);
const offSchema = z.object({ fromDay: setWeeklyOff.input.shape.fromDay, weekday: z.enum([...OWN_OFF, 'none'], t('hr.timeOff.pick')) });
const daysSchema = z.object({ days: z.string().trim().regex(/^([0-9]{1,3})?$/, t('hr.timeOff.number'))
  .transform((v) => (v === '' ? null : Number(v))).pipe(setLeaveDays.input.shape.days) });

export function TimeOffSection({ id, name }: { id: string; name: string }) {
  const may = useMe().permissions.includes('employees:write');
  const q = useApiQuery(timeOff, { id });
  const off = useApiMutation(setWeeklyOff, { invalidates: [timeOff] });
  const leave = useApiMutation(setLeaveDays, { invalidates: [timeOff] });
  const [changingOff, setChangingOff] = useState(false);
  const [type, setType] = useState<Data['leave'][number] | null>(null);
  const offColumns: Column<Data['offs'][number]>[] = [
    { id: 'from', header: t('hr.timeOff.from'), cell: (o) => formatDate(o.fromDay) },
    { id: 'day', header: t('hr.timeOff.weeklyOff'), cell: (o) => day(o.weekday) },
  ];
  const leaveColumns: Column<Data['leave'][number]>[] = [
    { id: 'type', header: t('hr.timeOff.type'), cell: (l) => l.name },
    { id: 'days', header: t('hr.timeOff.days'), cell: (l) => (l.own === null ? t('hr.timeOff.companyDays', { n: String(l.daysAYear) }) : String(l.own)) },
    ...(may ? [{ id: 'change', header: t('hr.timeOff.change'), cell: (l: Data['leave'][number]) => (
      <button type="button" className="kit-button" aria-label={t('hr.timeOff.changeFor', { type: l.name })} onClick={() => setType(l)}>{t('hr.timeOff.change')}</button>) }] : []),
  ];
  return (
    <section aria-labelledby="time-off-title">
      <h2 id="time-off-title">{t('hr.timeOff.title')}</h2>
      {q.data === undefined ? null : <p>{t('hr.timeOff.company', { day: day(q.data.company) })}</p>}
      {may ? <div className="admin-toolbar"><button type="button" className="kit-button" onClick={() => setChangingOff(true)}>{t('hr.timeOff.changeOff')}</button></div> : null}
      <DataTable caption={t('hr.timeOff.offs')} columns={offColumns} rowKey={(o) => o.fromDay} list={wholeList(q, (d) => d.offs)} empty={t('hr.timeOff.noOffs')} />
      <DataTable caption={t('hr.timeOff.leave')} columns={leaveColumns} rowKey={(l) => l.typeId} list={wholeList(q, (d) => d.leave)} empty={t('hr.timeOff.noTypes')} />

      <FormDialog open={changingOff} onOpenChange={setChangingOff} title={t('hr.timeOff.changeOff.title', { name })} description={t('hr.timeOff.changeOff.hint')}
        schema={offSchema} defaultValues={{ fromDay: '', weekday: '' as 'none' }} messages={HR_MESSAGES} cancel={t('admin.cancel')} action={t('hr.timeOff.save')}
        onSubmit={async (v) => {
          await off.submit({ id, fromDay: v.fromDay, weekday: v.weekday === 'none' ? null : v.weekday });
          setChangingOff(false);
          later(t('hr.timeOff.saved'));
        }}>
        <TextField name="fromDay" label={t('hr.timeOff.from')} type="date" />
        <SelectField name="weekday" label={t('hr.timeOff.weeklyOff')} placeholder={t('hr.timeOff.pick')}
          options={[...OWN_OFF, 'none' as const].map((d) => ({ value: d, label: day(d) }))} />
      </FormDialog>

      <FormDialog open={type !== null} onOpenChange={(open) => { if (!open) setType(null); }} title={t('hr.timeOff.days.title', { type: type?.name ?? '', name })}
        description={t('hr.timeOff.days.hint', { n: String(type?.daysAYear ?? 0) })} schema={daysSchema} defaultValues={{ days: String(type?.own ?? '') }}
        messages={HR_MESSAGES} cancel={t('admin.cancel')} action={t('hr.timeOff.save')} onSubmit={async (v) => {
          await leave.submit({ id, typeId: type?.typeId ?? '', days: v.days });
          setType(null);
          later(t('hr.timeOff.saved'));
        }}>
        <TextField name="days" label={t('hr.timeOff.days')} inputMode="numeric" autoComplete="off" />
      </FormDialog>
    </section>
  );
}
