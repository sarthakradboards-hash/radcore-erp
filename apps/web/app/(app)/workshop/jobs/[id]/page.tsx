'use client';
// A job card (RAD-180, jobs:read at the person's scope): what was taken in, with its receipt and its history. The tab strip
// is the card's sections; later workshop work (the checklist, the parts, the diagnosis) adds its own entries to TABS.
import { formatDate, formatMoment } from '@radcore/lib-common';
import { getJob, printJobReceipt } from '@radcore/lib-service/contract';
import { Tabs } from 'radix-ui';
import { useParams } from 'next/navigation';
import { useRef, type ReactNode } from 'react';
import type { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { ApiError } from '../../../../../lib/api-client.ts';
import { t, type MessageKey } from '../../../../../lib/i18n/index.ts';
import { OpenFor, TimeLeft } from '../../time-left.tsx';
import { PrintButtons } from '../../../sales/print-buttons.tsx';
import { EstimateTab } from './estimate-tab.tsx';
import { Supply } from './supply.tsx';
import { JobSteps } from './steps.tsx';
import { TrackingLink } from './tracking-link.tsx';
import { ChecklistTab, DiagnosisTab, PartsTab } from './work-tabs.tsx';
import { useCrumb } from '../../../../../components/shell/crumb.ts';

type Job = z.output<typeof getJob.output>;

function Overview({ job }: { job: Job }) {
  const pairs: [string, ReactNode][] = [
    [t('jobs.card.customer'), job.customer ?? '—'],
    [t('jobs.card.model'), job.model],
    [t('jobs.card.serial'), job.serialNo ?? '—'],
    [t('jobs.card.colour'), job.colour ?? '—'],
    [t('jobs.card.issue'), job.issue],
    ...(job.note === null ? [] : [[t('jobs.card.note'), job.note] as [string, ReactNode]]),
    [t('jobs.card.left'), job.itemsLeft.length === 0 ? t('jobs.card.leftNone') : job.itemsLeft.map((v) => t(`jobs.left.${v}` as MessageKey)).join(', ')],
    [t('jobs.card.warranty'), [t(`jobs.warranty.${job.warranty}` as MessageKey), ...(job.soldOn === null ? [] : [t('jobs.card.soldOn', { date: formatDate(job.soldOn) })]),
      ...(job.warrantyReason === null ? [] : [t('jobs.card.reason', { reason: job.warrantyReason })])].join('. ')],
    [t('jobs.card.deadline'), <TimeLeft key="deadline" clock={job.clock} />],
    [t('jobs.card.open'), <OpenFor key="open" open={job.daysOpen} />],
    ...(job.tat === null ? [] : [[t('jobs.card.tat'), t('jobs.card.tat.value', { n: String(job.tat.days), verdict: t(job.tat.onTime ? 'jobs.card.tat.onTime' : 'jobs.card.tat.breach') })] as [string, ReactNode]]),
    [t('jobs.card.photos'), String(job.photoIds.length)],
    [t('jobs.card.signatures'), t('jobs.card.signed', { customer: t(job.signatureIds.customer === null ? 'jobs.card.no' : 'jobs.card.yes'),
      receiver: t(job.signatureIds.receiver === null ? 'jobs.card.no' : 'jobs.card.yes') })],
  ];
  return (
    <>
      <dl>
        {pairs.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
      </dl>
      <h2>{t('jobs.card.history')}</h2>
      <ol>
        {job.events.map((e, i) => (
          <li key={i}>{t('jobs.card.history.row', { at: formatMoment(e.at), to: t(`jobs.status.${e.to}` as MessageKey), by: e.by.displayName ?? e.by.id })}
            {e.reason === null ? '' : ` — ${e.reason}`}</li>
        ))}
      </ol>
    </>
  );
}

/** The card's sections: each a key, a label and what it shows. W3 and W4 add theirs here, behind their own permission. */
const TABS: readonly { key: string; label: MessageKey; perm: string; render: (job: Job) => ReactNode }[] = [
  { key: 'overview', label: 'jobs.card.tab.overview', perm: 'jobs:read', render: (job) => <Overview job={job} /> },
  // W4 (RAD-183): the work tabs write only in `diagnosis`, and only for jobs:work.
  { key: 'checklist', label: 'service.tab.checklist', perm: 'jobs:read', render: (job) => <ChecklistTab id={job.id} status={job.status} /> },
  { key: 'parts', label: 'service.tab.parts', perm: 'jobs:read', render: (job) => <><PartsTab id={job.id} status={job.status} /><Supply id={job.id} status={job.status} /></> },
  { key: 'diagnosis', label: 'service.tab.diagnosis', perm: 'jobs:read', render: (job) => <DiagnosisTab id={job.id} status={job.status} /> },
  // W5 (RAD-184): prices are seen under estimates:read and worked under estimates:write.
  { key: 'estimate', label: 'service.tab.estimate', perm: 'estimates:read', render: (job) => <EstimateTab id={job.id} status={job.status} /> },
];

export default function JobCardPage() {
  const { id } = useParams<{ id: string }>();
  const { permissions } = useMe();
  const may = permissions.includes('jobs:read');
  // A step leaves the page without the button that was pressed, so focus goes to the heading, not the body.
  const heading = useRef<HTMLHeadingElement>(null);
  // The time left is the server's, so an open card asks again each minute.
  const q = useApiQuery(getJob, { id }, { enabled: may, refetchInterval: 60_000 });
  useCrumb(q.data?.number ?? null);
  if (!may) return <p className="admin-notice">{t('jobs.cannot', { key: 'jobs:read' })}</p>;
  if (q.error instanceof ApiError && q.error.code === 'not_found') return <p className="admin-notice">{t('jobs.card.notFound')}</p>;
  if (q.error !== null) return <p role="alert" className="admin-notice">{q.error instanceof ApiError ? q.error.envelope.message : t('jobs.err.offline')}</p>;
  if (q.data === undefined) return <p role="status">{t('loading')}</p>;
  const job = q.data;
  const tabs = TABS.filter((x) => permissions.includes(x.perm));
  return (
    <>
      <h1 ref={heading} tabIndex={-1}>{t('jobs.card.title', { number: job.number ?? '' })}</h1>
      <p>{t(`jobs.status.${job.status}` as MessageKey)}</p>
      <div className="kit-actions"><PrintButtons contract={printJobReceipt} id={job.id} papers={['a4']} label={t('jobs.card.receipt')} /></div>
      <JobSteps id={job.id} status={job.status} toHeading={() => setTimeout(() => heading.current?.focus(), 0)} />
      <TrackingLink id={job.id} />
      <Tabs.Root defaultValue="overview" className="admin-tabs">
        <Tabs.List aria-label={t('jobs.card.tabs')} className="kit-actions admin-choices">
          {tabs.map((x) => <Tabs.Trigger key={x.key} value={x.key} className="kit-button">{t(x.label)}</Tabs.Trigger>)}
        </Tabs.List>
        {tabs.map((x) => <Tabs.Content key={x.key} value={x.key}>{x.render(job)}</Tabs.Content>)}
      </Tabs.Root>
    </>
  );
}
