'use client';
// Routines (RAD-192): a task template with who does it and how often. routines:setup adds one and pauses or resumes it;
// a paused routine keeps its past tasks and makes no more. The daily job makes the tasks, never this page.
import { HomeLink, PageState } from '../../../../components/ui/page-state.tsx';
import { formatDate, indiaDate } from '@radcore/lib-common';
import { addRoutine, listRoutineHolders, listRoutines, setRoutineActive } from '@radcore/lib-ops/contract';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { CloseButton, Dialog } from '../../../../components/ui/dialog/dialog.tsx';
import { Menu } from '../../../../components/ui/dialog/menu.tsx';
import { SelectField, TextField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { ApiError } from '../../../../lib/api-client.ts';
import { t, type MessageKey } from '../../../../lib/i18n/index.ts';
import { wholeList } from '../../admin/workshop/shared.ts';

type Routine = z.output<typeof listRoutines.output>['items'][number];
const DAYS = [1, 2, 3, 4, 5, 6, 7] as const;
const day = (n: number) => t(`ops.day.${n as 1}`);
const nth = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;
const when = (r: Pick<Routine, 'every' | 'onDay'>) => r.every === 'daily' ? t('ops.when.daily')
  : t(`ops.when.${r.every}` as MessageKey, { day: r.every === 'weekly' ? day(r.onDay ?? 1) : nth(r.onDay ?? 1) } as never);
/** One choice carries both the kind and its day: daily, weekly:4 or monthly:15. */
const WHEN = [{ value: 'daily', label: t('ops.when.daily') },
  ...DAYS.map((d) => ({ value: `weekly:${d}`, label: when({ every: 'weekly', onDay: d }) })),
  ...Array.from({ length: 31 }, (_, i) => ({ value: `monthly:${i + 1}`, label: when({ every: 'monthly', onDay: i + 1 }) }))];
const formSchema = z.object({
  title: addRoutine.input.shape.title,
  assignee: z.string().min(1, t('ops.routines.person.pick')),
  when: z.string().min(1),
  startsOn: addRoutine.input.shape.startsOn,
});

export default function RoutinesPage() {
  const maySetUp = useMe().permissions.includes('routines:setup');
  const q = useApiQuery(listRoutines, {}, { enabled: maySetUp });
  const people = useApiQuery(listRoutineHolders, {}, { enabled: maySetUp });
  const [adding, setAdding] = useState(false);
  const refresh = { invalidates: [listRoutines] };
  const create = useApiMutation(addRoutine, refresh);
  const setActive = useApiMutation(setRoutineActive, refresh);
  const [problem, setProblem] = useState('');
  const toggle = (r: Routine) => {
    setProblem('');
    setActive.submit({ id: r.id, active: !r.active }).then(() => later(t(r.active ? 'ops.routines.pausedDone' : 'ops.routines.resumedDone', { title: r.title })),
      (e: unknown) => setProblem(e instanceof ApiError ? e.message : t('error.title')));
  };
  const columns: Column<Routine>[] = [
    { id: 'title', header: t('ops.col.task'), cell: (r) => r.title },
    { id: 'person', header: t('ops.routines.col.person'), cell: (r) => r.assigneeName ?? t('ops.routines.nobody') },
    { id: 'when', header: t('ops.routines.col.when'), cell: (r) => when(r) },
    { id: 'from', header: t('ops.routines.col.from'), cell: (r) => formatDate(r.startsOn) },
    { id: 'status', header: t('ops.col.status'), cell: (r) => t(r.active ? 'ops.routines.running' : 'ops.routines.paused') },
    { id: 'actions', header: t('ops.col.actions'), cell: (r) => (
      <Menu label={t('ops.routines.actionsFor', { title: r.title })} items={[{ label: t(r.active ? 'ops.routines.pause' : 'ops.routines.resume'),
        onSelect: () => toggle(r) }]} />
    ) },
  ];
  if (!maySetUp) return <PageState title={t('ops.routines.title')} action={<HomeLink />}><p>{t('ops.routines.cannot')}</p></PageState>;
  return (
    <>
      <h1>{t('ops.routines.title')}</h1>
      <p>{t('ops.routines.intro')}</p>
      <div className="admin-toolbar">
        <button type="button" className="kit-button kit-button-primary" onClick={() => setAdding(true)}>{t('ops.routines.add')}</button>
      </div>
      {problem === '' ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
      <DataTable caption={t('ops.routines.title')} columns={columns} rowKey={(r) => r.id} empty={t('ops.routines.empty')} list={wholeList(q, (d) => d.items)} />
      <Dialog open={adding} onOpenChange={setAdding} title={t('ops.routines.add')}>
        <Form schema={formSchema} saved={false} messages={{ unknown_person: t('ops.err.unknown_person') }}
          defaultValues={{ title: '', assignee: '', when: 'daily', startsOn: indiaDate(new Date()) }}
          onSubmit={async (v) => {
            const [every = 'daily', onDay] = v.when.split(':');
            await create.submit({ title: v.title, assignee: v.assignee, every: every as 'daily', onDay: onDay === undefined ? null : Number(onDay), startsOn: v.startsOn });
            setAdding(false);
            later(t('ops.routines.added'));
          }}>
          <TextField name="title" label={t('ops.routines.title.label')} autoComplete="off" />
          <SelectField name="assignee" label={t('ops.routines.person')} placeholder={t('ops.routines.person.pick')}
            options={(people.data?.items ?? []).map((p) => ({ value: p.id, label: p.displayName }))} />
          <SelectField name="when" label={t('ops.routines.when')} options={WHEN} />
          <TextField name="startsOn" label={t('ops.routines.from')} type="date" />
          <div className="kit-actions"><CloseButton>{t('ops.routines.cancel')}</CloseButton><SubmitButton>{t('ops.routines.save')}</SubmitButton></div>
        </Form>
      </Dialog>
    </>
  );
}
