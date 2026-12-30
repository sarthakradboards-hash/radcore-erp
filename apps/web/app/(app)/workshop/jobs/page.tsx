'use client';
// The job queue (RAD-180, jobs:read at the person's scope: a technician sees the jobs assigned to them): the open jobs by
// stage with a count strip, oldest first. A stage's button narrows the table to it.
import { HomeLink, PageState } from '../../../../components/ui/page-state.tsx';
import { getJobQueue, listBlockedOnParts, OPEN_JOB_STATUSES } from '@radcore/lib-service/contract';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import type { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { ViewSwitch } from '../../../../components/ui/record/board.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { formatMoment } from '@radcore/lib-common';
import { t, type MessageKey } from '../../../../lib/i18n/index.ts';
import { OpenFor, TimeLeft } from '../time-left.tsx';
import { wholeList } from '../../admin/workshop/shared.ts';
import { chooseInUrl, useShowFromUrl } from '../../show-from-url.ts';

type Row = z.output<typeof getJobQueue.output>['jobs'][number];
type Blocked = z.output<typeof listBlockedOnParts.output>['jobs'][number];
const status = (s: string) => t(`jobs.status.${s}` as MessageKey);

/** Jobs waiting in Awaiting Spare, each with what is on order and when; late orders are said so in words. */
function Blocked() {
  const q = useApiQuery(listBlockedOnParts, {});
  const columns: Column<Blocked>[] = [
    { id: 'job', header: t('blocked.col.job'), cell: (j) => <Link href={`/workshop/jobs/${j.id}`}>{j.number ?? '—'}</Link> },
    { id: 'model', header: t('blocked.col.model'), cell: (j) => j.model },
    { id: 'parts', header: t('blocked.col.parts'), cell: (j) => j.orders.map((o) => t('blocked.part', { name: o.name, n: String(o.count), late: o.late ? ` (${t('supply.late')})` : '' })).join(', ') },
  ];
  return <DataTable caption={t('blocked.title')} columns={columns} rowKey={(j) => j.id} empty={t('blocked.none')} list={wholeList(q, (d) => d.jobs)} />;
}

function JobQueue() {
  const { permissions } = useMe();
  const may = permissions.includes('jobs:read');
  const overdueOnly = useSearchParams().get('show') === 'overdue';
  // The time left is the server's, so the list asks again each minute.
  const q = useApiQuery(getJobQueue, overdueOnly ? { show: 'overdue' } : {}, { enabled: may, refetchInterval: 60_000 });
  const asked = useShowFromUrl(OPEN_JOB_STATUSES, 'stage');
  const stage: string = asked === 'all' ? '' : asked;
  const setStage = (value: string) => chooseInUrl({ stage: value });
  const counts = q.data?.counts ?? [];
  const columns: Column<Row>[] = [
    { id: 'number', header: t('jobs.queue.col.number'), cell: (j) => <Link href={`/workshop/jobs/${j.id}`}>{j.number ?? '—'}</Link> },
    { id: 'customer', header: t('jobs.queue.col.customer'), cell: (j) => j.customer ?? '—' },
    { id: 'model', header: t('jobs.queue.col.model'), cell: (j) => j.model },
    { id: 'issue', header: t('jobs.queue.col.issue'), cell: (j) => j.issue },
    { id: 'warranty', header: t('jobs.queue.col.warranty'), cell: (j) => t(`jobs.warranty.${j.warranty}` as MessageKey) },
    { id: 'status', header: t('jobs.queue.col.status'), cell: (j) => status(j.status) },
    { id: 'deadline', header: t('jobs.queue.col.deadline'), cell: (j) => <TimeLeft clock={j.clock} /> },
    { id: 'open', header: t('jobs.queue.col.open'), cell: (j) => <OpenFor open={j.daysOpen} /> },
    { id: 'received', header: t('jobs.queue.col.received'), cell: (j) => formatMoment(j.receivedAt) },
  ];
  if (!may) return <PageState title={t('jobs.queue.title')} action={<HomeLink />}><p>{t('jobs.cannot')}</p></PageState>;
  const total = counts.reduce((n, c) => n + c.n, 0);
  return (
    <>
      <h1>{t('jobs.queue.title')}</h1>
      <ViewSwitch on="list" list="/workshop/jobs" board="/workshop/jobs/board" />
      <p>{t('jobs.queue.intro')}</p>
      {permissions.includes('jobs:intake') ? <p><Link className="kit-button kit-button-primary" href="/workshop/jobs/new">{t('jobs.new')}</Link></p> : null}
      <p>{overdueOnly ? <Link href="/workshop/jobs">{t('jobs.queue.showAll')}</Link> : <Link href="/workshop/jobs?show=overdue">{t('jobs.queue.overdue', { n: String(q.data?.overdue ?? 0) })}</Link>}</p>
      <div role="group" aria-label={t('jobs.queue.counts')} className="kit-actions">
        <button type="button" className="kit-button" aria-pressed={stage === ''} onClick={() => setStage('')}>{t('jobs.queue.all', { n: String(total) })}</button>
        {counts.map((c) => (
          <button key={c.status} type="button" className="kit-button" aria-pressed={stage === c.status} onClick={() => setStage(c.status)}>
            {t('jobs.queue.stage', { status: status(c.status), n: String(c.n) })}
          </button>
        ))}
      </div>
      <DataTable caption={t('jobs.queue.title')} columns={columns} rowKey={(j) => j.id} empty={t('jobs.queue.empty')}
        list={wholeList(q, (d) => d.jobs.filter((j) => stage === '' || j.status === stage))} />
      <Blocked />
    </>
  );
}

/** useSearchParams needs a Suspense boundary on a page rendered per request. */
export default function JobQueuePage() {
  return <Suspense fallback={<p>{t('loading')}</p>}><JobQueue /></Suspense>;
}
