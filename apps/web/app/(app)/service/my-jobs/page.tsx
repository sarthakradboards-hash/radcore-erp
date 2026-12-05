'use client';
// A technician's own jobs (RAD-182): the queue at the person's scope, so a technician sees only the jobs given to them.
// The API sends no price, payment or contact, so this screen has none to hide.
import { getJobQueue } from '@radcore/lib-service/contract';
import type { z } from 'zod';
import { PhoneAlerts } from '../../../../components/shell/phone-alerts.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { statusName, t } from '../../../../lib/i18n/index.ts';
import { wholeList } from '../../admin/workshop/shared.ts';

type Job = z.output<typeof getJobQueue.output>['jobs'][number];

const columns: Column<Job>[] = [
  { id: 'number', header: t('tech.col.number'), cell: (j) => (j.number === null ? '' : j.number) },
  { id: 'model', header: t('tech.col.model'), cell: (j) => j.model },
  { id: 'customer', header: t('tech.col.customer'), cell: (j) => j.customer ?? '' },
  { id: 'issue', header: t('tech.col.issue'), cell: (j) => j.issue },
  { id: 'status', header: t('tech.col.status'), cell: (j) => statusName(j.status) },
];

export default function MyJobsPage() {
  const q = useApiQuery(getJobQueue, {});
  return (
    <>
      <h1>{t('tech.mine.title')}</h1>
      <p>{t('tech.mine.intro')}</p>
      <PhoneAlerts />
      <DataTable caption={t('tech.mine.title')} columns={columns} rowKey={(j) => j.id} empty={t('tech.mine.empty')} list={wholeList(q, (d) => d.jobs)} />
    </>
  );
}
