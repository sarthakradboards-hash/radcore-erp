'use client';
// Assigning or changing a job's technician (RAD-247, jobs:assign): one dialog for the job page, the jobs board and the
// Technicians page. The server holds the rules; the button shows only on a received job that is still open.
import { getJob, getJobQueue, getTechnicians, OPEN_JOB_STATUSES, reassignJob } from '@radcore/lib-service/contract';
import { useState } from 'react';
import { useWatch } from 'react-hook-form';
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

const CODES = ['cannot_work_jobs', 'wrong_status', 'same_technician', 'reason_needed'] as const;
const MESSAGES: Partial<Record<string, string>> = Object.fromEntries(CODES.map((c) => [c, t(`tech.err.${c}`)]));
const first = z.object({ userId: z.string().min(1, t('tech.assign.choose')), reason: z.string() });
// A move also says why.
const moving = first.extend({ reason: reassignJob.input.shape.reason.unwrap() });

// A holder whose role no longer works jobs isn't among the people; the technicians list may still name them.
const holderName = (data: Data, id: string) =>
  data.people.find((p) => p.id === id)?.name ?? data.technicians.find((x) => x.userId === id)?.name ?? t('tech.assign.someone');

/** At the picker, before the press: who is set up for the job's type, and whether the one chosen is (the server's rule for flagging it). */
function Outside({ data, jobId }: { data: Data; jobId: string }) {
  const userId = useWatch({ name: 'userId' }) as string;
  const type = data.jobs.find((j) => j.id === jobId)?.productTypeId;
  const setUp = (id: string) => data.technicians.some((x) => x.userId === id && x.active && x.productTypeIds.includes(type ?? ''));
  if (type === undefined) return null;
  if (userId !== '') return setUp(userId) ? null : <p role="status">{t('tech.assign.outsideHint')}</p>;
  const names = data.people.filter((p) => setUp(p.id)).map((p) => p.name).join(', ');
  return <p className="kit-field-hint">{names === '' ? t('tech.assign.noneSetUp') : t('tech.assign.setUp', { names })}</p>;
}

export function AssignDialog({ job, data, onClose, onDone }: {
  job: Job | null; data: Data | undefined; onClose: () => void; onDone: (said: string) => void;
}) {
  const move = useApiMutation(reassignJob, { invalidates: [getTechnicians, getJob, getJobQueue] });
  const held = job !== null && job.technicianId !== null;
  // Somebody else assigned it while the pop-up was open: the server calls this a move, so the box appears.
  const [raced, setRaced] = useState<string | null>(null);
  const why = held || (job !== null && raced === job.id);
  const people = data?.people ?? [];
  const holder = data === undefined || job === null || job.technicianId === null ? undefined : holderName(data, job.technicianId);
  return (
    <Dialog open={job !== null} onOpenChange={(o) => { if (!o) onClose(); }}
      title={t(held ? 'tech.reassign.title' : 'tech.assign.title', { number: job?.number ?? '' })}
      {...(holder !== undefined && { description: t('tech.assign.now', { name: holder }) })}>
      {job === null ? null : (
        <Form schema={why ? moving : first} saved={false} messages={MESSAGES} defaultValues={{ userId: '', reason: '' }}
          onSubmit={async (v) => {
            await move.submit({ id: job.id, userId: v.userId, ...(why && { reason: v.reason }) })
              .catch((e: { code?: string }) => { if (e.code === 'reason_needed') setRaced(job.id); throw e; });
            onClose();
            onDone(t(held ? 'tech.reassign.done' : 'tech.assign.done'));
          }}>
          <SelectField name="userId" label={t('tech.reassign.to')} placeholder={t('tech.reassign.to')}
            options={people.filter((p) => p.id !== job.technicianId).map((p) => ({ value: p.id, label: p.name }))} />
          {data === undefined ? null : <Outside data={data} jobId={job.id} />}
          {why ? <TextAreaField name="reason" label={t('tech.reassign.reason')} hint={t('tech.reassign.reason.hint')} rows={3} /> : null}
          <FormActions cancel={t('tech.cancel')} submit={t(held ? 'tech.reassign' : 'tech.assign')} />
        </Form>
      )}
    </Dialog>
  );
}

/** Who holds a job and the button that gives it away, for a card or a page's header. A held job's change is rare enough for the
 * header's menu (`more`), the first assignment is not. `gone` runs when that first assignment takes the main button away. */
export function useAssign(jobId: string, status: string, primary = false, gone?: () => void) {
  const may = useMe().permissions.includes('jobs:assign');
  // A counter form isn't received yet, so it has no technician to give.
  const received = status !== 'at_counter' && (OPEN_JOB_STATUSES as readonly string[]).includes(status);
  const q = useApiQuery(getTechnicians, {}, { enabled: may && received, refetchInterval: 60_000 });
  const [asking, setAsking] = useState<false | 'first' | 'change'>(false);
  const [notice, setNotice] = useState('');
  const job = q.data?.jobs.find((j) => j.id === jobId);
  if (!may || !received || q.data === undefined || job === undefined) return null;
  const ask = () => { setNotice(''); setAsking(job.technicianId === null ? 'first' : 'change'); };
  return {
    held: job.technicianId !== null,
    holder: job.technicianId === null ? t('tech.unassigned') : t('tech.assign.now', { name: holderName(q.data, job.technicianId) }),
    /** The name alone, for a fact already labelled Technician. */
    name: job.technicianId === null ? t('tech.unassigned') : holderName(q.data, job.technicianId),
    button: (
      <button type="button" className={primary ? 'kit-button kit-button-primary' : 'kit-button'} onClick={ask}>
        {t(job.technicianId === null ? 'tech.assign' : 'tech.change')}<span className="visually-hidden"> {job.number}</span>
      </button>
    ),
    more: { label: t(job.technicianId === null ? 'tech.assign' : 'tech.change'), onSelect: ask },
    rest: (
      <>
        {notice === '' ? null : <p role="status">{notice}</p>}
        <AssignDialog job={asking === false ? null : job} data={q.data} onClose={() => setAsking(false)}
          onDone={(said) => {
            // A first assignment from the job's page also says what comes next; the page opens that tab.
            const next = primary && asking === 'first';
            setNotice(next && status === 'diagnosis' ? `${said} ${t('tech.assign.next')}` : said);
            if (next) gone?.();
          }} />
      </>
    ),
  };
}

export function AssignTechnician({ jobId, status }: { jobId: string; status: string }) {
  const assign = useAssign(jobId, status);
  return assign === null ? null : (
    <>
      {/* Its own paragraph, so it never runs on from the time left on a board card, and a long name wraps. */}
      <p className="kit-field-value">{assign.holder}</p>
      {assign.button}
      {assign.rest}
    </>
  );
}
