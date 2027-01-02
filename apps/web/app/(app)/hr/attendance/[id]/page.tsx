'use client';
// One person's month, day by day (RAD-214): the status, the clock times, and every correction with its reason. HR or
// the person's manager corrects a day with a reason that is kept beside what it was.
import { formatDate, formatMoment, indiaDate } from '@radcore/lib-common';
import { attendanceDays, attendanceMonth, correctDay, DAY_STATUSES } from '@radcore/lib-hr/contract';
import { useParams, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { z } from 'zod';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { CheckboxField, SelectField, TextAreaField } from '../../../../../components/ui/form/fields.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../../lib/i18n/index.ts';
import { wholeList } from '../../../admin/workshop/shared.ts';
import { HR_MESSAGES } from '../../shared.ts';
import { monthText } from '../../../../../lib/month.ts';

type Day = z.output<typeof attendanceDays.output>['days'][number];
const status = (s: string) => t(`hr.att.status.${s}` as MessageKey);
const schema = z.object({ status: z.enum(DAY_STATUSES), late: z.boolean(), reason: correctDay.input.shape.reason });

export default function PersonAttendancePage() {
  const employeeId = String(useParams()['id']);
  const asked = useSearchParams().get('month');
  // A bad or missing month in the address shows this month.
  const month = asked !== null && attendanceMonth.input.safeParse({ month: asked }).success ? asked : indiaDate(new Date()).slice(0, 7);
  const q = useApiQuery(attendanceDays, { employeeId, month });
  const save = useApiMutation(correctDay, { invalidates: [attendanceDays, attendanceMonth] });
  const [fixing, setFixing] = useState<string | null>(null);
  const mayCorrect = q.data?.mayCorrect === true;
  const columns: Column<Day>[] = [
    { id: 'day', header: t('hr.att.col.day'), cell: (d) => formatDate(d.day) },
    { id: 'status', header: t('hr.att.col.status'), cell: (d) => <>{status(d.status)}{d.late ? ` · ${t('hr.att.late')}` : ''}</> },
    { id: 'in', header: t('hr.att.col.in'), cell: (d) => (d.clockIn === null ? '' : formatMoment(d.clockIn)) },
    { id: 'out', header: t('hr.att.col.out'), cell: (d) => (d.clockOut === null ? '' : formatMoment(d.clockOut)) },
    { id: 'history', header: t('hr.att.col.history'), cell: (d) => (
      <ul>{d.corrections.map((c) => (
        <li key={c.at}>{t('hr.att.changed', { before: c.before === null ? t('hr.att.noBefore') : status(c.before), after: status(c.after), reason: c.reason,
          by: c.by.displayName ?? '', at: formatMoment(c.at) })}
          {c.beforeLate !== c.afterLate && !(c.beforeLate === null && !c.afterLate) ? t(c.afterLate ? 'hr.att.lateSet' : 'hr.att.lateCleared') : ''}</li>
      ))}</ul>
    ) },
    ...(mayCorrect ? [{ id: 'act', header: '', cell: (d: Day) => (
      <button type="button" className="kit-button" aria-label={t('hr.att.correctFor', { day: formatDate(d.day) })} onClick={() => setFixing(d.day)}>{t('hr.att.correct')}</button>
    ) }] : []),
  ];
  return (
    <>
      <h1>{q.data?.name ?? t('hr.att.title')} · {monthText(month)}</h1>
      <DataTable pick={false} caption={t('hr.att.title')} columns={columns} rowKey={(d) => d.day} empty={t('hr.att.empty')} list={wholeList(q, (d) => d.days)} />
      <FormDialog key={fixing ?? ''} open={fixing !== null} onOpenChange={(o) => { if (!o) setFixing(null); }} title={t('hr.att.correct.title', { day: fixing === null ? '' : formatDate(fixing) })}
        schema={schema} defaultValues={{ status: q.data?.days.find((d) => d.day === fixing)?.status ?? 'present', late: q.data?.days.find((d) => d.day === fixing)?.late ?? false, reason: '' }} messages={HR_MESSAGES} cancel={t('admin.cancel')} action={t('hr.att.correct.action')}
        onSubmit={async (v) => {
          await save.submit({ employeeId, day: fixing ?? '', ...v });
          setFixing(null);
          later(t('hr.att.corrected'));
        }}>
        <SelectField name="status" label={t('hr.att.correct.status')} options={DAY_STATUSES.map((s) => ({ value: s, label: status(s) }))} />
        <CheckboxField name="late" label={t('hr.att.correct.late')} />
        <TextAreaField name="reason" label={t('hr.att.correct.reason')} />
      </FormDialog>
    </>
  );
}
