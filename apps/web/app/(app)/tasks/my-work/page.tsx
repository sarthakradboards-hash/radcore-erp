'use client';
// My work (RAD-192): the signed-in person's own open tasks, oldest due first, overdue ones flagged. Ticking one done
// takes it off the list. Reading this page never makes a task; the daily job does (RC-177).
import { myWork, tickTask } from '@radcore/lib-ops/contract';
import type { z } from 'zod';
import { announce } from '../../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { formatDate } from '@radcore/lib-common';

type Task = z.output<typeof myWork.output>['items'][number];

export default function MyWorkPage() {
  const q = useApiQuery(myWork, {});
  const tickIt = useApiMutation(tickTask, { invalidates: [myWork] });
  const tick = (task: Task) => {
    tickIt.submit({ id: task.id }).then(() => announce(t('ops.ticked', { title: task.title })), () => announce(t('ops.err.not_found')));
  };
  const columns: Column<Task>[] = [
    { id: 'title', header: t('ops.col.task'), cell: (r) => r.title },
    { id: 'due', header: t('ops.col.due'), cell: (r) => (r.dueOn === null ? t('ops.noDate') : formatDate(r.dueOn)) },
    { id: 'status', header: t('ops.col.status'), cell: (r) => (r.overdue ? <strong>{t('ops.overdue')}</strong> : t('ops.onTime')) },
    { id: 'actions', header: t('ops.col.actions'), cell: (r) => (
      <button type="button" className="kit-button" aria-label={t('ops.doneFor', { title: r.title })} disabled={tickIt.isPending}
        onClick={() => tick(r)}>{t('ops.done')}</button>
    ) },
  ];
  return (
    <>
      <h1>{t('ops.myWork.title')}</h1>
      <p>{t('ops.myWork.intro')}</p>
      <DataTable caption={t('ops.myWork.title')} columns={columns} rowKey={(r) => r.id} empty={t('ops.myWork.empty')} list={{
        items: q.data?.items ?? [], hasNextPage: false, fetchNextPage: () => undefined, isFetchingNextPage: false,
        isPending: q.isPending, error: q.error, refetch: () => void q.refetch(),
      }} />
    </>
  );
}
