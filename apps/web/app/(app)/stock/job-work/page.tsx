'use client';
// Job work challans (RAD-144 on RAD-142's contracts, ADR-008 §11): newest first, a page at a time. The open ones are what
// the job workers still hold; past their return days, section 143 says tax may fall due, so they're a filter of their own.
// job_work:write sends goods out; receipts answer what was sent.
import { formatDate } from '@radcore/lib-common';
import { listJobWorkChallans } from '@radcore/lib-stock/contract';
import Link from 'next/link';
import { useState } from 'react';
import type { z } from 'zod';
import type { Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { DocList } from '../../doc-list.tsx';
import { statusName } from '../shared.tsx';

type Row = z.output<typeof listJobWorkChallans.output>['items'][number];
type Show = 'all' | 'open' | 'late' | 'cancelled';
const columns: Column<Row>[] = [
  { id: 'number', header: t('stock.col.number'), cell: (r) => <Link href={`/stock/job-work/${r.id}`}>{r.number}</Link> },
  { id: 'from', header: t('stock.jobWork.from'), cell: (r) => r.fromName },
  { id: 'party', header: t('stock.jobWork.party'), cell: (r) => r.partyName },
  { id: 'date', header: t('stock.col.date'), cell: (r) => formatDate(r.businessDate) },
  { id: 'state', header: t('stock.col.status'), cell: (r) => (r.status === 'cancelled' ? statusName('cancelled')
    : !r.open ? t('stock.jobWork.closed') : r.pastReturnDays ? t('stock.jobWork.late', { days: String(r.ageDays) })
      : t('stock.jobWork.openFor', { days: String(r.ageDays) })) },
];
const FILTERS: Record<Show, z.input<typeof listJobWorkChallans.input>['filter']> = {
  all: {}, open: { status: 'posted', open: true }, late: { status: 'posted', pastReturnDays: true }, cancelled: { status: 'cancelled' },
};

export default function JobWorkChallansPage() {
  const [show, setShow] = useState<Show>('all');
  const list = useApiList(listJobWorkChallans, { filter: FILTERS[show] });
  return (
    <DocList title={t('stock.jobWork.title')} intro={t('stock.jobWork.intro')} label={t('stock.status')}
      show={show} onShow={setShow} all={t('stock.jobWork.show.all')} statuses={['open', 'late', 'cancelled'] as const}
      name={(s) => t(`stock.jobWork.show.${s}`)}
      actions={<Link className="kit-button" href="/stock/job-work/receipts">{t('stock.jobWork.receipts')}</Link>}
      add={{ may: 'job_work:write', href: '/stock/job-work/new', label: t('stock.jobWork.new') }}
      list={list} columns={columns} empty={t('stock.jobWork.empty')} />
  );
}
