'use client';
// Technicians (RAD-182, jobs:assign): who takes which product types, and the open jobs with whoever holds them, each
// reassignable with a reason. The server holds every rule (round robin, outside-the-rules flag, removal); this only asks.
import { getTechnicians, putTechnician, reassignJob, removeTechnician } from '@radcore/lib-service/contract';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { Dialog } from '../../../../components/ui/dialog/dialog.tsx';
import { FormActions } from '../../../../components/ui/dialog/form-dialog.tsx';
import { Menu } from '../../../../components/ui/dialog/menu.tsx';
import { CheckboxField, CheckboxesField, SelectField, TextAreaField } from '../../../../components/ui/form/fields.tsx';
import { Form } from '../../../../components/ui/form/form.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { statusName, t } from '../../../../lib/i18n/index.ts';
import { ConfirmDialog } from '../../admin/shared.tsx';
import { wholeList } from '../../admin/workshop/shared.ts';

type Data = z.output<typeof getTechnicians.output>;
type Tech = Data['technicians'][number];
type Job = Data['jobs'][number];

const CODES = ['cannot_work_jobs', 'unknown_product_type', 'has_open_jobs', 'wrong_status', 'same_technician'] as const;
const MESSAGES: Partial<Record<string, string>> = Object.fromEntries(CODES.map((c) => [c, t(`tech.err.${c}`)]));
const techSchema = z.object({ userId: z.string().min(1, t('tech.person.hint')), active: z.boolean(), productTypeIds: z.array(z.string()) });
const reassignSchema = z.object({ userId: z.string().min(1, t('tech.reassign.to')), reason: reassignJob.input.shape.reason });

export default function TechniciansPage() {
  const may = useMe().permissions.includes('jobs:assign');
  const q = useApiQuery(getTechnicians, {}, { enabled: may });
  const refresh = { invalidates: [getTechnicians] };
  const save = useApiMutation(putTechnician, refresh);
  const drop = useApiMutation(removeTechnician, refresh);
  const [removing, setRemoving] = useState<Tech | null>(null);
  const move = useApiMutation(reassignJob, refresh);
  const [tech, setTech] = useState<Tech | 'new' | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [notice, setNotice] = useState('');
  const data = q.data;
  const typeName = (id: string) => data?.types.find((x) => x.id === id)?.name ?? '';
  const personName = (id: string | null) => (id === null ? t('tech.unassigned') : data?.people.find((p) => p.id === id)?.name
    ?? data?.technicians.find((x) => x.userId === id)?.name ?? '');
  const techColumns: Column<Tech>[] = [
    { id: 'name', header: t('tech.col.name'), cell: (x) => x.name },
    { id: 'types', header: t('tech.col.types'), cell: (x) => (x.productTypeIds.length === 0 ? t('tech.types.none') : x.productTypeIds.map(typeName).join(', ')) },
    { id: 'active', header: t('tech.col.active'), cell: (x) => t(x.active ? 'tech.active.yes' : 'tech.active.no') },
    { id: 'open', header: t('tech.col.open'), cell: (x) => String(x.openJobs) },
    { id: 'actions', header: t('tech.col.actions'), cell: (x) => (
      <Menu label={t('tech.actionsFor', { name: x.name })} items={[
        { label: t('tech.edit'), onSelect: () => setTech(x) },
        { label: t('tech.remove'), onSelect: () => setRemoving(x) },
      ]} />
    ) },
  ];
  const jobColumns: Column<Job>[] = [
    { id: 'number', header: t('tech.col.number'), cell: (j) => j.number },
    { id: 'model', header: t('tech.col.model'), cell: (j) => j.model },
    { id: 'status', header: t('tech.col.status'), cell: (j) => statusName(j.status) },
    { id: 'with', header: t('tech.col.with'), cell: (j) => personName(j.technicianId) },
    { id: 'actions', header: t('tech.col.actions'), cell: (j) => (
      <button type="button" className="kit-button" onClick={() => setJob(j)}>{t('tech.reassign')}<span className="visually-hidden"> {j.number}</span></button>
    ) },
  ];
  if (!may) return <><h1>{t('tech.title')}</h1><p className="admin-notice">{t('tech.cannot')}</p></>;
  const setUp = new Set(data?.technicians.map((x) => x.userId));
  return (
    <>
      <h1>{t('tech.title')}</h1>
      <p>{t('tech.intro')}</p>
      <button type="button" className="kit-button" onClick={() => setTech('new')}>{t('tech.add')}</button>
      <DataTable caption={t('tech.title')} columns={techColumns} rowKey={(x) => x.userId} empty={t('tech.empty')} list={wholeList(q, (d) => d.technicians)} />
      <h2>{t('tech.jobs.title')}</h2>
      {notice === '' ? null : <p role="status">{notice}</p>}
      <DataTable caption={t('tech.jobs.title')} columns={jobColumns} rowKey={(j) => j.id} empty={t('tech.jobs.empty')} list={wholeList(q, (d) => d.jobs)} />
      <ConfirmDialog open={removing !== null} onOpenChange={(o) => { if (!o) setRemoving(null); }} messages={MESSAGES}
        title={t('tech.remove.title', { name: removing?.name ?? '' })} body={t('tech.remove.body')} action={t('tech.remove')} done={t('tech.removed')}
        onConfirm={async () => { if (removing !== null) await drop.submit({ userId: removing.userId }); }} />
      <Dialog open={tech !== null} onOpenChange={(o) => { if (!o) setTech(null); }} title={tech === null || tech === 'new' ? t('tech.add') : t('tech.edit.title', { name: tech.name })}>
        {tech === null ? null : (
          <Form schema={techSchema} saved={false} messages={MESSAGES}
            defaultValues={tech === 'new' ? { userId: '', active: true, productTypeIds: [] } : { userId: tech.userId, active: tech.active, productTypeIds: tech.productTypeIds }}
            onSubmit={async (v) => { await save.submit(v); setTech(null); later(t('tech.saved')); }}>
            {tech === 'new' ? (
              <SelectField name="userId" label={t('tech.person')} hint={t('tech.person.hint')} placeholder={t('tech.person')}
                options={(data?.people ?? []).filter((p) => !setUp.has(p.id)).map((p) => ({ value: p.id, label: p.name }))} />
            ) : null}
            <CheckboxField name="active" label={t('tech.active')} />
            <CheckboxesField name="productTypeIds" label={t('tech.types')} options={(data?.types ?? []).map((x) => ({ value: x.id, label: x.name }))} />
            <FormActions cancel={t('tech.cancel')} submit={t('tech.save')} />
          </Form>
        )}
      </Dialog>
      <Dialog open={job !== null} onOpenChange={(o) => { if (!o) setJob(null); }} title={t('tech.reassign.title', { number: job?.number ?? '' })}>
        {job === null ? null : (
          <Form schema={reassignSchema} saved={false} messages={MESSAGES} defaultValues={{ userId: '', reason: '' }}
            onSubmit={async (v) => {
              const { outsideRules } = await move.submit({ id: job.id, ...v });
              setJob(null);
              setNotice(t(outsideRules ? 'tech.reassign.outside' : 'tech.reassign.done'));
            }}>
            <SelectField name="userId" label={t('tech.reassign.to')} placeholder={t('tech.reassign.to')}
              options={(data?.people ?? []).filter((p) => p.id !== job.technicianId).map((p) => ({ value: p.id, label: p.name }))} />
            <TextAreaField name="reason" label={t('tech.reassign.reason')} hint={t('tech.reassign.reason.hint')} rows={3} />
            <FormActions cancel={t('tech.cancel')} submit={t('tech.reassign')} />
          </Form>
        )}
      </Dialog>
    </>
  );
}
