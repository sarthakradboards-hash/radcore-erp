'use client';
// My work (RAD-192): the signed-in person's own open tasks, oldest due first, overdue ones flagged. Ticking one done
// takes it off the list. Reading this page never makes a task; the daily job does (RC-177).
import { myWork, tickTask } from '@radcore/lib-ops/contract';
import { useState } from 'react';
import { z } from 'zod';
import { announce } from '../../../../components/ui/live-region.tsx';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { CloseButton, Dialog } from '../../../../components/ui/dialog/dialog.tsx';
import { TextField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { ApiError } from '../../../../lib/api-client.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { ClockCard } from '../../hr/clock.tsx';
import { LeaveCard } from '../../hr/leave.tsx';
import { PayslipsCard } from '../../hr/payslips.tsx';
import { wholeList } from '../../admin/workshop/shared.ts';
import { formatDate } from '@radcore/lib-common';

const NOTE = z.object({ note: z.string().trim().max(500) });
type Task = z.output<typeof myWork.output>['items'][number];

export default function MyWorkPage() {
  const q = useApiQuery(myWork, {});
  const mayTick = useMe().permissions.includes('tasks:write');
  const tickIt = useApiMutation(tickTask, { invalidates: [myWork] });
  const [problem, setProblem] = useState('');
  const [ticking, setTicking] = useState<Task | null>(null);
  const tick = (task: Task, note: string) => {
    setProblem('');
    setTicking(null);
    // not_found is the task having left this person's sight; any other refusal says what the server said.
    tickIt.submit({ id: task.id, ...(note === '' ? {} : { note }) }).then(() => { announce(t('ops.ticked', { title: task.title })); document.getElementById('my-work-title')?.focus(); },
      (e: unknown) => setProblem(!(e instanceof ApiError) ? t('error.title') : e.code === 'not_found' ? t('ops.err.not_found') : e.message));
  };
  const columns: Column<Task>[] = [
    { id: 'title', header: t('ops.col.task'), cell: (r) => r.title },
    { id: 'due', header: t('ops.col.due'), cell: (r) => (r.dueOn === null ? t('ops.noDate') : formatDate(r.dueOn)) },
    { id: 'status', header: t('ops.col.status'), cell: (r) => (r.overdue ? <strong>{t('ops.overdue')}</strong> : t('ops.onTime')) },
    ...(mayTick ? [{ id: 'actions', header: t('ops.col.actions'), cell: (r: Task) => (
      <button type="button" className="kit-button" aria-label={t('ops.doneFor', { title: r.title })} aria-disabled={tickIt.isPending}
        onClick={() => { if (!tickIt.isPending) setTicking(r); }}>{t('ops.done')}</button>
    ) }] : []),
  ];
  return (
    <>
      <h1 id="my-work-title" tabIndex={-1}>{t('ops.myWork.title')}</h1>
      <p>{t('ops.myWork.intro')}</p>
      <ClockCard />
      <LeaveCard />
      <PayslipsCard />
      {problem === '' ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
      <DataTable caption={t('ops.myWork.title')} columns={columns} rowKey={(r) => r.id} empty={t('ops.myWork.empty')} list={wholeList(q, (d) => d.items)} />
      <Dialog open={ticking !== null} onOpenChange={(o) => { if (!o) setTicking(null); }} title={t('ops.doneTitle', { title: ticking?.title ?? '' })}>
        {ticking === null ? null : (
          <Form schema={NOTE} saved={false} defaultValues={{ note: '' }} onSubmit={(v) => { tick(ticking, v.note); return Promise.resolve(); }}>
            <TextField name="note" label={t('ops.doneNote')} autoComplete="off" />
            <div className="kit-actions"><CloseButton>{t('ops.routines.cancel')}</CloseButton><SubmitButton>{t('ops.doneConfirm')}</SubmitButton></div>
          </Form>
        )}
      </Dialog>
    </>
  );
}
