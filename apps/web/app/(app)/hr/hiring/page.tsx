'use client';
// Hiring (RAD-212, ADR-014 §2): an opening's applicants moved through their stages, and "Hire", which makes the employee
// and opens their profile. employees:read sees it; employees:write adds and moves. Phone masked without pii:read.
import { FailedNote, HomeLink, PageState } from '../../../../components/ui/page-state.tsx';
import { GST_STATES } from '@radcore/lib-common';
import { addApplicant, addOpening, hireApplicant, listApplicants, listEmployees, listOpenings, moveApplicant, setOpening } from '@radcore/lib-hr/contract';
import { useRouter } from '../../../../components/ui/page-router.ts';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { Menu, type MenuItem } from '../../../../components/ui/dialog/menu.tsx';
import { SelectField, TextAreaField, TextField } from '../../../../components/ui/form/fields.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { Pii } from '../../../../components/ui/masked.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../lib/i18n/index.ts';
import { wholeList } from '../../admin/workshop/shared.ts';
import { ConfirmDialog } from '../../admin/shared.tsx';
import { failure, HR_MESSAGES, optional } from '../shared.ts';

type Applicant = z.output<typeof listApplicants.output>['applicants'][number];
const MOVES = moveApplicant.input.shape.stage.options;
const openingSchema = addOpening.input;
const applicantSchema = z.object({ name: addApplicant.input.shape.name, phone: optional(z.string()).pipe(addApplicant.input.shape.phone),
  email: optional(z.string()).pipe(addApplicant.input.shape.email), notes: optional(z.string().max(1000)) });
const s = hireApplicant.input.shape;
const hireSchema = z.object({ code: s.code, joinedOn: s.joinedOn, designation: s.designation, department: optional(z.string().max(80)),
  managerId: optional(z.string()), workState: z.string().min(1, t('hr.hiring.state.pick')).pipe(s.workState) });
const STATES = Object.entries(GST_STATES).sort(([, a], [, b]) => a.localeCompare(b)).map(([value, label]) => ({ value, label }));
const stage = (x: string) => t(`hr.stage.${x}` as MessageKey);

export default function HiringPage() {
  const { permissions } = useMe();
  const may = permissions.includes('employees:read');
  const mayWrite = permissions.includes('employees:write');
  const router = useRouter();
  const listed = useApiQuery(listOpenings, {}, { enabled: may });
  const openings = listed.data?.openings ?? [];
  const [picked, setPicked] = useState('');
  const current = openings.find((o) => o.id === picked) ?? openings[0];
  const applicants = useApiQuery(listApplicants, { openingId: current?.id ?? '' }, { enabled: current !== undefined });
  const managers = useApiQuery(listEmployees, { filter: { status: 'active' }, limit: 200 }, { enabled: mayWrite }).data?.items ?? [];
  const refresh = { invalidates: [listOpenings, listApplicants] };
  const newOpening = useApiMutation(addOpening, refresh);
  const toggle = useApiMutation(setOpening, refresh);
  const newApplicant = useApiMutation(addApplicant, refresh);
  const move = useApiMutation(moveApplicant, refresh);
  const hire = useApiMutation(hireApplicant, { invalidates: [listApplicants, listEmployees] });
  const [acting, setActing] = useState<'opening' | 'applicant' | { kind: 'hire' | 'reject'; a: Applicant } | null>(null);
  const close = (open: boolean) => { if (!open) setActing(null); };
  const hiring = typeof acting === 'object' && acting?.kind === 'hire' ? acting.a : null;
  const rejecting = typeof acting === 'object' && acting?.kind === 'reject' ? acting.a : null;
  const [problem, setProblem] = useState('');
  const tried = (p: Promise<unknown>, done?: string) => p.then(() => { setProblem(''); if (done !== undefined) later(done); }, (e: unknown) => setProblem(failure(e)));

  const actions = (a: Applicant): MenuItem[] => [
    ...MOVES.filter((m) => m !== a.stage).map((m) => ({ label: t('hr.hiring.moveTo', { stage: stage(m) }), onSelect: () => {
      if (m === 'rejected') setActing({ kind: 'reject', a });
      else void tried(move.submit({ id: a.id, stage: m }), stage(m));
    } })),
    ...(a.stage === 'rejected' ? [] : [{ label: t('hr.hiring.hire'), onSelect: () => setActing({ kind: 'hire', a }) }]),
  ];
  const columns: Column<Applicant>[] = [
    { id: 'name', header: t('hr.col.name'), cell: (a) => a.name },
    { id: 'phone', header: t('hr.col.phone'), cell: (a) => <Pii value={a.phone ?? t('hr.none')} /> },
    { id: 'stage', header: t('hr.col.stage'), cell: (a) => stage(a.stage) },
    ...(mayWrite ? [{ id: 'actions', header: t('hr.col.actions'), cell: (a: Applicant) => (a.stage === 'hired' ? null
      : <Menu label={t('hr.hiring.actionsFor', { name: a.name })} items={actions(a)} />) }] : []),
  ];
  if (!may) return <PageState title={t('hr.hiring.title')} action={<HomeLink />}><p>{t('hr.cannot')}</p></PageState>;
  return (
    <>
      <h1>{t('hr.hiring.title')}</h1>
      <div className="admin-toolbar">
        {listed.data === undefined ? (listed.error === null ? <p role="status">{t('loading')}</p> : <FailedNote error={listed.error} retry={listed.refetch} />)
          : openings.length === 0 ? <p>{t('hr.hiring.openings.none')}</p> : (
          <label>{t('hr.hiring.opening')}{' '}
            <select value={current?.id ?? ''} onChange={(e) => setPicked(e.currentTarget.value)}>
              {openings.map((o) => <option key={o.id} value={o.id}>{o.open ? o.title : t('hr.hiring.closed', { title: o.title })}</option>)}
            </select>
          </label>
        )}
        {mayWrite ? <button type="button" className="kit-button" onClick={() => setActing('opening')}>{t('hr.hiring.addOpening')}</button> : null}
        {mayWrite && current !== undefined ? (
          <>
            <button type="button" className="kit-button kit-button-primary" onClick={() => setActing('applicant')}>{t('hr.hiring.addApplicant')}</button>
            <button type="button" className="kit-button" onClick={() => void tried(toggle.submit({ id: current.id, open: !current.open }))}>
              {t(current.open ? 'hr.hiring.close' : 'hr.hiring.reopen')}
            </button>
          </>
        ) : null}
      </div>
      {problem === '' ? null : <p role="alert" className="admin-notice">{problem}</p>}
      {current === undefined ? null : (
        <DataTable caption={t('hr.hiring.applicants')} columns={columns} rowKey={(a) => a.id} list={wholeList(applicants, (d) => d.applicants)}
          empty={t('hr.hiring.applicants.empty')} />
      )}

      <ConfirmDialog open={rejecting !== null} onOpenChange={close} title={t('hr.reject.title', { name: rejecting?.name ?? '' })}
        body={t('hr.reject.body')} action={t('hr.reject.action')} done={t('hr.stage.rejected')} messages={HR_MESSAGES}
        onConfirm={async () => { if (rejecting !== null) await move.submit({ id: rejecting.id, stage: 'rejected' }); }} />

      <FormDialog open={acting === 'opening'} onOpenChange={close} title={t('hr.hiring.addOpening')} schema={openingSchema} defaultValues={{ title: '' }}
        cancel={t('admin.cancel')} action={t('hr.hiring.addOpening')} onSubmit={async (v) => {
          setPicked((await newOpening.submit(v)).id);
          setActing(null);
        }}>
        <TextField name="title" label={t('hr.hiring.openingTitle')} autoComplete="off" />
      </FormDialog>

      <FormDialog open={acting === 'applicant'} onOpenChange={close} title={t('hr.hiring.addApplicant')} schema={applicantSchema} messages={HR_MESSAGES}
        defaultValues={{ name: '', phone: '', email: '', notes: '' }} cancel={t('admin.cancel')} action={t('hr.hiring.addApplicant')}
        onSubmit={async (v) => {
          await newApplicant.submit({ openingId: current?.id ?? '', ...v });
          setActing(null);
        }}>
        <TextField name="name" label={t('hr.col.name')} autoComplete="off" />
        <TextField name="phone" label={t('hr.col.phone')} type="tel" autoComplete="off" />
        <TextField name="email" label={t('hr.col.email')} type="email" autoComplete="off" />
        <TextAreaField name="notes" label={t('hr.hiring.notes')} />
      </FormDialog>

      <FormDialog open={hiring !== null} onOpenChange={close} title={t('hr.hiring.hire.title', { name: hiring?.name ?? '' })} schema={hireSchema}
        defaultValues={{ code: '', joinedOn: '', designation: current?.title ?? '', department: '', managerId: '', workState: '' }} messages={HR_MESSAGES}
        cancel={t('admin.cancel')} action={t('hr.hiring.hire')} onSubmit={async (v) => {
          const { id } = await hire.submit({ id: hiring?.id ?? '', ...v });
          router.push(`/hr/employees/${id}`);
        }}>
        <TextField name="code" label={t('hr.hiring.code')} autoComplete="off" />
        <TextField name="joinedOn" label={t('hr.hiring.joinedOn')} type="date" />
        <TextField name="designation" label={t('hr.col.designation')} autoComplete="off" />
        <TextField name="department" label={t('hr.profile.department')} autoComplete="off" />
        <SelectField name="managerId" label={t('hr.profile.manager')} placeholder={t('hr.hiring.manager.none')}
          options={managers.map((m) => ({ value: m.id, label: `${m.name} (${m.code})` }))} />
        <SelectField name="workState" label={t('hr.profile.state')} placeholder={t('hr.hiring.state.pick')} options={STATES} />
      </FormDialog>
    </>
  );
}
