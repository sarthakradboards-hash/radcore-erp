'use client';
// Assigning or changing a job's technician (RAD-247, jobs:assign): one dialog for the job page, the jobs board and the
// Technicians page. The server holds the rules; the button shows only on a received job that is still open.
import { getJob, getJobQueue, getTechnicians, OPEN_JOB_STATUSES, reassignJob } from '@radcore/lib-service/contract';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../components/shell/session-provider.tsx';
import { Dialog } from '../../../components/ui/dialog/dialog.tsx';
import { FormActions } from '../../../components/ui/dialog/form-dialog.tsx';
import { SelectField, TextAreaField } from '../../../components/ui/form/fields.tsx';
import { Form } from '../../../components/ui/form/form.tsx';
import { useApiMutation, useApiQuery } from '../../../lib/api/query.ts';
import { t } from '../../../lib/i18n/index.ts';

type Data = z.output<typeof getTechnicians.output>;
type Job = Pick<Data['jobs'][number], 'id' | 'number' | 'technicianId'>;

const CODES = ['cannot_work_jobs', 'wrong_status', 'same_technician'] as const;
const MESSAGES: Partial<Record<string, string>> = Object.fromEntries(CODES.map((c) => [c, t(`tech.err.${c}`)]));
const schema = z.object({ userId: z.string().min(1, t('tech.reassign.to')), reason: reassignJob.input.shape.reason });

export function AssignDialog({ job, people, onClose, onDone }: {
  job: Job | null; people: Data['people']; onClose: () => void; onDone: (said: string) => void;
}) {
  const move = useApiMutation(reassignJob, { invalidates: [getTechnicians, getJob, getJobQueue] });
  const held = job !== null && job.technicianId !== null;
  const holder = people.find((p) => p.id === job?.technicianId)?.name;
  return (
    <Dialog open={job !== null} onOpenChange={(o) => { if (!o) onClose(); }}
      title={t(held ? 'tech.reassign.title' : 'tech.assign.title', { number: job?.number ?? '' })}
      {...(holder !== undefined && { description: t('tech.assign.now', { name: holder }) })}>
      {job === null ? null : (
        <Form schema={schema} saved={false} messages={MESSAGES} defaultValues={{ userId: '', reason: '' }}
          onSubmit={async (v) => {
            const { outsideRules } = await move.submit({ id: job.id, ...v });
            onClose();
            onDone(t(outsideRules ? (held ? 'tech.reassign.outside' : 'tech.assign.outside') : held ? 'tech.reassign.done' : 'tech.assign.done'));
          }}>
          <SelectField name="userId" label={t('tech.reassign.to')} placeholder={t('tech.reassign.to')}
            options={people.filter((p) => p.id !== job.technicianId).map((p) => ({ value: p.id, label: p.name }))} />
          <TextAreaField name="reason" label={t('tech.reassign.reason')} hint={t('tech.reassign.reason.hint')} rows={3} />
          <FormActions cancel={t('tech.cancel')} submit={t(held ? 'tech.reassign' : 'tech.assign')} />
        </Form>
      )}
    </Dialog>
  );
}

export function AssignTechnician({ jobId, status }: { jobId: string; status: string }) {
  const may = useMe().permissions.includes('jobs:assign');
  // A counter form isn't received yet, so it has no technician to give.
  const received = status !== 'at_counter' && (OPEN_JOB_STATUSES as readonly string[]).includes(status);
  const q = useApiQuery(getTechnicians, {}, { enabled: may && received, refetchInterval: 60_000 });
  const [asking, setAsking] = useState(false);
  const [notice, setNotice] = useState('');
  const job = q.data?.jobs.find((j) => j.id === jobId);
  if (!may || !received || job === undefined) return null;
  return (
    <>
      <button type="button" className="kit-button" onClick={() => { setNotice(''); setAsking(true); }}>
        {t(job.technicianId === null ? 'tech.assign' : 'tech.change')}<span className="visually-hidden"> {job.number}</span>
      </button>
      {notice === '' ? null : <p role="status">{notice}</p>}
      <AssignDialog job={asking ? job : null} people={q.data?.people ?? []} onClose={() => setAsking(false)} onDone={setNotice} />
    </>
  );
}
