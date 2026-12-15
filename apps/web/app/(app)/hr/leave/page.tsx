'use client';
// Leave to decide (RAD-215): the asks waiting for this person's decision: everyone's with leave:approve, else their
// team's. Approve at once; reject with a reason. Never your own.
import { formatDate } from '@radcore/lib-common';
import { decideLeave, waitingLeave } from '@radcore/lib-hr/contract';
import { useState } from 'react';
import { z } from 'zod';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { TextAreaField } from '../../../../components/ui/form/fields.tsx';
import { announce, later } from '../../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { wholeList } from '../../admin/workshop/shared.ts';
import { days } from '../leave.tsx';
import { failure, HR_MESSAGES } from '../shared.ts';

type Ask = z.output<typeof waitingLeave.output>['items'][number];
const schema = z.object({ reason: decideLeave.input.shape.reason.unwrap().min(1, t('hr.leave.sayWhy')) });

export default function LeaveToDecidePage() {
  const q = useApiQuery(waitingLeave, {});
  const decide = useApiMutation(decideLeave, { invalidates: [waitingLeave] });
  const [rejecting, setRejecting] = useState<Ask | null>(null);
  const [problem, setProblem] = useState('');
  const approve = (r: Ask) => {
    setProblem('');
    decide.submit({ id: r.id, decision: 'approve' }).then(() => announce(t('hr.leave.approved')), (e: unknown) => setProblem(failure(e)));
  };
  const columns: Column<Ask>[] = [
    { id: 'who', header: t('hr.leave.col.who'), cell: (r) => r.employee },
    { id: 'type', header: t('hr.leave.col.type'), cell: (r) => r.type },
    { id: 'when', header: t('hr.leave.col.when'), cell: (r) => (r.fromDay === r.toDay ? formatDate(r.fromDay) : `${formatDate(r.fromDay)} – ${formatDate(r.toDay)}`) },
    { id: 'days', header: t('hr.leave.col.days'), cell: (r) => days(r.halves) },
    { id: 'note', header: t('hr.leave.note'), cell: (r) => r.note ?? '' },
    { id: 'act', header: '', cell: (r) => (
      <>
        <button type="button" className="kit-button" aria-label={t('hr.leave.approveFor', { name: r.employee })} aria-disabled={decide.isPending} onClick={() => { if (!decide.isPending) approve(r); }}>{t('hr.leave.approve')}</button>{' '}
        <button type="button" className="kit-button" aria-label={t('hr.leave.rejectFor', { name: r.employee })} onClick={() => setRejecting(r)}>{t('hr.leave.reject')}</button>
      </>
    ) },
  ];
  return (
    <>
      <h1>{t('hr.leave.decide.title')}</h1>
      <p>{t('hr.leave.decide.intro')}</p>
      {problem === '' ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
      <DataTable caption={t('hr.leave.decide.title')} columns={columns} rowKey={(r) => r.id} empty={t('hr.leave.decide.empty')} list={wholeList(q, (d) => d.items)} />
      <FormDialog key={rejecting?.id ?? ''} open={rejecting !== null} onOpenChange={(o) => { if (!o) setRejecting(null); }} title={t('hr.leave.reject.title', { name: rejecting?.employee ?? '' })}
        schema={schema} defaultValues={{ reason: '' }} messages={HR_MESSAGES} cancel={t('admin.cancel')} action={t('hr.leave.reject')}
        onSubmit={async (v) => {
          await decide.submit({ id: rejecting?.id ?? '', decision: 'reject', reason: v.reason });
          setRejecting(null);
          later(t('hr.leave.rejected'));
        }}>
        <TextAreaField name="reason" label={t('hr.leave.reason')} />
      </FormDialog>
    </>
  );
}
