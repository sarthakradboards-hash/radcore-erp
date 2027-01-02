'use client';
// A job's page (RAD-180, jobs:read at the person's scope; RAD-225 in the form layout): what was taken in and its history on
// the sheet, the stage on the status bar, the steps and Create invoice in the header. The tabs are the job's sections (the
// checklist, the parts, the diagnosis, the estimate with its parts and labour lines); later work adds its own to TABS.
import { HomeLink, PageState } from '../../../../../components/ui/page-state.tsx';
import { formatDate, formatMoment } from '@radcore/lib-common';
import { getJob, getJobWork, printJobReceipt } from '@radcore/lib-service/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Fragment, useState, type ReactNode } from 'react';
import type { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { FormView } from '../../../../../components/ui/record/form-view.tsx';
import { Missing, StatusBar } from '../../../../../components/ui/record/record.tsx';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../../lib/i18n/index.ts';
import { OpenFor, TimeLeft } from '../../time-left.tsx';
import { useAssign } from '../../assign-technician.tsx';
import { PrintButtons } from '../../../sales/print-buttons.tsx';
import { EstimateTab } from './estimate-tab.tsx';
import { Supply } from './supply.tsx';
import { useJobSteps } from './steps.tsx';
import { HandBack, isHeld, type Mark } from './hand-back.tsx';
import { useTrackingLink } from './tracking-link.tsx';
import { ChecklistTab, DiagnosisTab, PartsTab, useTypedCounts } from './work-tabs.tsx';
import '../../../admin/admin.css';
import { ApiError } from '../../../../../lib/api-client.ts';
import { useCrumb } from '../../../../../components/shell/crumb.ts';

type Job = z.output<typeof getJob.output>;

function Overview({ job, holder }: { job: Job; holder: string | undefined }) {
  const pairs: [string, ReactNode][] = [
    [t('jobs.card.customer'), job.customer ?? '—'],
    ...(holder === undefined ? [] : [[t('jobs.register.col.technician'), holder] as [string, ReactNode]]),
    [t('jobs.card.model'), job.model],
    [t('jobs.card.serial'), job.serialNo ?? '—'],
    [t('jobs.card.colour'), job.colour ?? '—'],
    [t('jobs.card.issue'), job.issue],
    ...(job.note === null ? [] : [[t('jobs.card.note'), job.note] as [string, ReactNode]]),
    [t('jobs.card.left'), job.itemsLeft.length === 0 ? t('jobs.card.leftNone') : job.itemsLeft.map((v) => t(`jobs.left.${v}` as MessageKey)).join(', ')],
    [t('jobs.card.warranty'), [t(`jobs.warranty.${job.warranty}` as MessageKey), ...(job.soldOn === null ? [] : [t('jobs.card.soldOn', { date: formatDate(job.soldOn) })]),
      ...(job.warrantyReason === null ? [] : [t('jobs.card.reason', { reason: job.warrantyReason })])].join('. ')],
    // A finished job has no clock left to show: an empty "Deadline" beside "deadline missed" read as if there had been none.
    ...(job.clock === null && job.tat !== null ? [] : [[t('jobs.card.deadline'), <TimeLeft key="deadline" clock={job.clock} />] as [string, ReactNode]]),
    [t('jobs.card.open'), <OpenFor key="open" open={job.daysOpen} />],
    ...(job.tat === null ? [] : [[t('jobs.card.tat'), t('jobs.card.tat.value', { n: String(job.tat.days), verdict: t(job.tat.onTime ? 'jobs.card.tat.onTime' : 'jobs.card.tat.breach') })] as [string, ReactNode]]),
    [t('jobs.card.photos'), String(job.photoIds.length)],
    [t('jobs.card.signatures'), t('jobs.card.signed', { customer: t(job.signatureIds.customer === null ? 'jobs.card.no' : 'jobs.card.yes'),
      receiver: t(job.signatureIds.receiver === null ? 'jobs.card.no' : 'jobs.card.yes') })],
  ];
  return (
    <dl className="admin-facts">
      {pairs.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>)}
    </dl>
  );
}

/** Its own tab, so the checklist is on the first screen. */
function History({ job }: { job: Job }) {
  return (
    <ol>
      {job.events.map((e, i) => (
        <li key={i}>{t('jobs.card.history.row', { at: formatMoment(e.at), to: t(`jobs.status.${e.to}` as MessageKey), by: e.by.displayName ?? e.by.id })}
          {e.reason === null ? '' : ` — ${e.reason}`}</li>
      ))}
    </ol>
  );
}

/** The card's sections: each a key, a label and what it shows. W3 and W4 add theirs here, behind their own permission. */
const TABS: readonly { key: string; label: MessageKey; perm: string; render: (job: Job, counts: ReturnType<typeof useTypedCounts>) => ReactNode }[] = [
  // W4 (RAD-183): the work tabs write only in `diagnosis`, and only for jobs:work.
  { key: 'checklist', label: 'service.tab.checklist', perm: 'jobs:read', render: (job) => <ChecklistTab id={job.id} status={job.status} /> },
  { key: 'parts', label: 'service.tab.parts', perm: 'jobs:read', render: (job, counts) => <><PartsTab id={job.id} status={job.status} counts={counts} /><Supply id={job.id} status={job.status} /></> },
  { key: 'diagnosis', label: 'service.tab.diagnosis', perm: 'jobs:read', render: (job) => <DiagnosisTab id={job.id} status={job.status} /> },
  // W5 (RAD-184): prices are seen under estimates:read and worked under estimates:write.
  { key: 'estimate', label: 'service.tab.estimate', perm: 'estimates:read', render: (job) => <EstimateTab id={job.id} status={job.status} /> },
  { key: 'history', label: 'jobs.card.history', perm: 'jobs:read', render: (job) => <History job={job} /> },
];

/** The tab the current stage is worked on; any other stage opens on the first. */
const STAGE_TAB: Partial<Record<string, string>> = { quote: 'estimate', approval: 'estimate', repair: 'parts', parts: 'parts' };

const STEPS = ['at_counter', 'diagnosis', 'quote', 'approval', 'repair', 'ready', 'handed_back'] as const;

/** A step's button, or Assign technician, leaves once it is done, taking the keyboard: the page's heading takes it (as the payment dialog does). */
const toHeading = () => setTimeout(() => {
  const h = document.querySelector<HTMLElement>('#main h1');
  if (h === null) return;
  h.tabIndex = -1;
  h.focus();
}, 0);

export default function JobCardPage() {
  const { id } = useParams<{ id: string }>();
  const { permissions } = useMe();
  const may = permissions.includes('jobs:read');
  // The time left is the server's, so an open card asks again each minute.
  // Once billed or sent for approval, the steps stay away until a good read of the job says where it is: a failed refresh still reads Ready.
  const [mark, setMark] = useState<Mark>(null);
  const q = useApiQuery(getJob, { id }, { enabled: may, refetchInterval: 60_000 });
  const work = useApiQuery(getJobWork, { id }, { enabled: may && q.data?.status === 'ready' });
  // A job that can't be opened is only "Job" in the trail: nothing of it, its number included, is shown.
  useCrumb(q.data?.number ?? (q.error === null ? null : t('jobs.card.crumb')));
  const hidden = q.data !== undefined && ((mark?.kind === 'billed' && q.data.status === 'ready') || (q.data.status === 'ready' && isHeld(mark, work.data)));
  const steps = useJobSteps({ id, status: q.data?.status ?? '', hidden, toHeading });
  const track = useTrackingLink(id);
  const counts = useTypedCounts(q.data?.status ?? '');
  // With no step or bill next, giving the job to somebody is the main thing to do.
  const assignIsMain = q.data?.status !== 'repair' && q.data?.status !== 'ready';
  const [assigned, setAssigned] = useState(false);
  const assign = useAssign(id, q.data?.status ?? '', assignIsMain, () => { setAssigned(true); toHeading(); });
  if (!may) return <PageState title={t('state.noAccess')} action={<HomeLink />}><p>{t('jobs.cannot')}</p></PageState>;
  // A failed background refresh keeps the job drawn, so what was typed in a tab and the steps already taken stay.
  if (q.data === undefined && q.error !== null) {
    // Not there, or not theirs: trying again can never help, so the way out is the main button.
    if (q.error instanceof ApiError && q.error.status === 404) {
      const mine = permissions.includes('jobs:work');
      return (
        <PageState title={t('state.failed')} action={<Link className="kit-button kit-button-primary" href={mine ? '/service/my-jobs' : '/workshop/jobs'}>{t(mine ? 'tech.nav.jobs' : 'jobs.nav.queue')}</Link>}>
          <p role="alert">{t('jobs.card.notFound')}</p>
        </PageState>
      );
    }
    return <Missing back={<Link href="/workshop/jobs">{t('jobs.nav.queue')}</Link>} text={t('jobs.card.notFound')} error={q.error} retry={q.refetch} />;
  }
  if (q.data === undefined) return <p role="status">{t('loading')}</p>;
  const job = q.data;
  return (
    <>
      <FormView
        actions={(
          <>
            <PrintButtons contract={printJobReceipt} id={job.id} papers={['a4']} label={t('jobs.card.receipt')} />
            {track?.button}
            {steps.actions}
            <HandBack id={job.id} status={job.status} warranty={job.warranty === 'warranty'} toHeading={toHeading} mark={mark} onMark={setMark} />
            {assign === null ? null : <>{assign.held || !assignIsMain ? null : assign.button}{assign.rest}</>}
          </>
        )}
        more={[...(assign !== null && (assign.held || !assignIsMain) ? [assign.more] : []), ...steps.more]}
        badge={t(`jobs.status.${job.status}` as MessageKey)}
        status={<StatusBar label={t('jobs.card.step')} steps={STEPS.map((key) => ({ key, label: t(`jobs.status.${key}` as MessageKey) }))} current={job.status} />}
        linked={track?.rest}
        title={t('jobs.card.title', { number: job.number ?? '' })} fields={<Overview job={job} holder={assign?.name} />} tabsLabel={t('jobs.card.tabs')}
        start={STAGE_TAB[job.status]} jumpTo={job.status === 'quote' ? 'estimate' : assigned && job.status === 'diagnosis' ? 'diagnosis' : null}
        tabs={TABS.filter((x) => permissions.includes(x.perm)).map((x) => ({ key: x.key, label: t(x.label), content: x.render(job, counts) }))} />
    </>
  );
}
