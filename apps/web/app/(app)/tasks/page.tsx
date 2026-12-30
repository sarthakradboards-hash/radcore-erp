'use client';
// The task board (RAD-193, M6-O2): a project's tasks in three columns, To do, Doing and Done. A task moves with its
// "Move" menu (the kit's Radix menu, which works for keyboard, screen readers and touch). Allocating sends the owner the
// card showed, so when two people allocate one task at once the second is told task_taken and the board reloads.
// Every rule is the server's; the board draws what it sends and words what it refuses.
import { readFailure } from '../../../lib/api/read-failure.ts';
import { FailedNote } from '../../../components/ui/page-state.tsx';
import { formatDate } from '@radcore/lib-common';
import {
  addProject, addTask, allocateTask, listProjects, listTaskPeople, listTasks, moveTask, TASK_STATUSES,
} from '@radcore/lib-ops/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { z } from 'zod';
import { ShowMore } from '../accounts/bank/show-more.tsx';
import { useMe } from '../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../components/ui/dialog/form-dialog.tsx';
import { Menu } from '../../../components/ui/dialog/menu.tsx';
import { SelectField, TextField } from '../../../components/ui/form/fields.tsx';
import { announce, later } from '../../../components/ui/live-region.tsx';
import { ApiError } from '../../../lib/api-client.ts';
import { keyOf, useApiList, useApiMutation, useApiQuery } from '../../../lib/api/query.ts';
import { t } from '../../../lib/i18n/index.ts';

type Task = z.output<typeof listTasks.output>['items'][number];
type Status = (typeof TASK_STATUSES)[number];

const MESSAGES: Partial<Record<string, string>> = {
  task_taken: t('tasks.err.task_taken'), project_taken: t('tasks.err.project_taken'), unknown_person: t('tasks.err.unknown_person'),
  unknown_project: t('tasks.err.unknown_project'), project_closed: t('tasks.err.project_closed'), not_found: t('tasks.err.not_found'),
};
const statusName = (s: Status) => t(`tasks.status.${s}`);
const allocateSchema = z.object({ to: z.string().min(1, t('tasks.allocate.pick')) });
const taskSchema = z.object({ title: addTask.input.shape.title, dueOn: z.string() });

function AllocateDialog({ task, onClose }: { task: Task; onClose: () => void }) {
  const people = useApiQuery(listTaskPeople, {}).data?.items ?? [];
  const allocate = useApiMutation(allocateTask, { invalidates: [listTasks] });
  const client = useQueryClient();
  return (
    <FormDialog open onOpenChange={(open) => { if (!open) onClose(); }} title={t('tasks.allocateFor', { title: task.title })}
      description={t('tasks.allocate.body')} schema={allocateSchema} defaultValues={{ to: '' }} messages={MESSAGES}
      cancel={t('tasks.cancel')} action={t('tasks.allocate')} onSubmit={async (v) => {
        try {
          await allocate.submit({ id: task.id, from: task.owner?.id ?? null, to: v.to });
        } catch (e) {
          // Someone else won: the board shows the task as it is now, behind this refusal.
          if (e instanceof ApiError && e.code === 'task_taken') await client.invalidateQueries({ queryKey: keyOf(listTasks) });
          throw e;
        }
        onClose();
        later(t('tasks.allocated', { title: task.title }));
      }}>
      <SelectField name="to" label={t('tasks.allocate.to')} placeholder={t('tasks.allocate.pick')}
        options={people.map((p) => ({ value: p.id, label: p.displayName }))} />
    </FormDialog>
  );
}

type CardProps = { mayWrite: boolean; mayAllocate: boolean; onMove: (task: Task, to: Status) => void; onAllocate: (task: Task) => void };

function Column({ project, status, ...props }: { project: string; status: Status } & CardProps) {
  const headingId = useId();
  const list = useApiList(listTasks, { filter: { project, status } }, { limit: 50 });
  const { mayWrite, mayAllocate, onMove, onAllocate } = props;
  return (
    <section aria-labelledby={headingId} className="board-column" data-status={status}>
      <h2 id={headingId} tabIndex={-1}>{statusName(status)}</h2>
      {list.error !== null ? <FailedNote error={list.error} retry={list.refetch} />
        : list.isPending ? <p>{t('loading')}</p>
        : list.items.length === 0 ? <p>{t('tasks.empty')}</p> : (
          <ol className="crm-list">{list.items.map((task) => (
            <li key={task.id} className="board-card" data-task={task.id}>
              <p className="crm-list-head">{task.title}</p>
              <p className="kit-field-hint">{task.owner?.displayName ?? t('tasks.owner.none')}</p>
              {task.dueOn === null ? null : <p className="kit-field-hint">{t('tasks.due', { date: formatDate(task.dueOn) })}</p>}
              {mayWrite ? (
                <Menu label={t('tasks.moveFor', { title: task.title })} items={TASK_STATUSES.filter((s) => s !== status)
                  .map((s) => ({ label: t('tasks.moveTo', { status: statusName(s) }), onSelect: () => onMove(task, s) }))} />
              ) : null}
              {mayAllocate ? (
                <button type="button" className="kit-button" aria-label={t('tasks.allocateFor', { title: task.title })}
                  onClick={() => onAllocate(task)}>{t('tasks.allocate')}</button>
              ) : null}
            </li>
          ))}</ol>
        )}
      <ShowMore list={list} label={t('tasks.more')} whole={t('tasks.whole')} />
    </section>
  );
}

export default function TaskBoardPage() {
  const perms = useMe().permissions;
  const mayWrite = perms.includes('tasks:write');
  const mayAllocate = perms.includes('tasks:allocate');
  const pickId = useId();
  const projectsQuery = useApiQuery(listProjects, {});
  const projects = projectsQuery.data?.items;
  const [chosen, setChosen] = useState('');
  const project = chosen || projects?.[0]?.id || '';
  const [dialog, setDialog] = useState<'project' | 'task' | Task | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const move = useApiMutation(moveTask, { invalidates: [listTasks] });
  const newProject = useApiMutation(addProject, { invalidates: [listProjects] });
  const newTask = useApiMutation(addTask, { invalidates: [listTasks] });
  const onMove = (task: Task, to: Status) => {
    setProblem(null);
    move.submit({ id: task.id, status: to }).then(
      () => {
        // The card has left its column: focus follows it, or its new column's heading while it isn't on the first page.
        requestAnimationFrame(() => {
          const col = document.querySelector(`[data-status="${to}"]`);
          (col?.querySelector<HTMLElement>(`[data-task="${task.id}"] button`) ?? col?.querySelector<HTMLElement>('h2'))?.focus();
        });
        announce(t('tasks.moved', { title: task.title, status: statusName(to) }));
      },
      (e: unknown) => setProblem(e instanceof ApiError ? MESSAGES[e.code] ?? e.message : t('error.title')),
    );
  };
  const close = () => setDialog(null);
  return (
    <>
      <h1>{t('tasks.title')}</h1>
      <p>{t('tasks.intro')}</p>
      <div className="admin-toolbar">
        {projectsQuery.error !== null ? <p role="alert" className="kit-form-alert">{projectsQuery.error instanceof ApiError && projectsQuery.error.status === 403 ? t('tasks.forbidden') : readFailure(projectsQuery.error).words}</p> : projects === undefined ? <p>{t('loading')}</p> : projects.length === 0 ? <p>{t('tasks.project.none')}</p> : (
          <div className="kit-field">
            <label htmlFor={pickId}>{t('tasks.project')}</label>
            <select id={pickId} className="kit-select" value={project} onChange={(e) => setChosen(e.currentTarget.value)}>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
        )}
        {mayAllocate ? <button type="button" className="kit-button" onClick={() => setDialog('project')}>{t('tasks.project.add')}</button> : null}
        {mayWrite && project !== '' ? (
          <button type="button" className="kit-button kit-button-primary" onClick={() => setDialog('task')}>{t('tasks.add')}</button>
        ) : null}
      </div>
      {problem === null ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
      {project === '' ? null : (
        <div className="board">
          {TASK_STATUSES.map((s) => <Column key={s} project={project} status={s} mayWrite={mayWrite} mayAllocate={mayAllocate}
            onMove={onMove} onAllocate={setDialog} />)}
        </div>
      )}
      {dialog === 'project' ? (
        <FormDialog open onOpenChange={(open) => { if (!open) close(); }} title={t('tasks.project.add')} schema={addProject.input}
          defaultValues={{ name: '' }} messages={MESSAGES} cancel={t('tasks.cancel')} action={t('tasks.project.save')} onSubmit={async (v) => {
            const { id } = await newProject.submit(v);
            setChosen(id);
            close();
            later(t('tasks.project.added', { name: v.name }));
          }}>
          <TextField name="name" label={t('tasks.project.name')} autoComplete="off" />
        </FormDialog>
      ) : dialog === 'task' ? (
        <FormDialog open onOpenChange={(open) => { if (!open) close(); }} title={t('tasks.add')} schema={taskSchema}
          defaultValues={{ title: '', dueOn: '' }} messages={MESSAGES} cancel={t('tasks.cancel')} action={t('tasks.add.save')} onSubmit={async (v) => {
            await newTask.submit({ project, title: v.title, ...(v.dueOn === '' ? {} : { dueOn: v.dueOn }) });
            close();
            later(t('tasks.added', { title: v.title }));
          }}>
          <TextField name="title" label={t('tasks.add.title')} autoComplete="off" />
          <TextField name="dueOn" label={t('tasks.add.due')} type="date" />
        </FormDialog>
      ) : dialog === null ? null : <AllocateDialog task={dialog} onClose={close} />}
    </>
  );
}
