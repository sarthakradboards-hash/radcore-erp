'use client';
// Price-list approvals (RAD-99 on RAD-98 and RAD-38): the drafts waiting, oldest first. prices:approve (which the server
// grants only to a session signed in with the second factor) opens one, sees what it changes against the prices in
// force, and approves exactly that version or rejects it with a reason. The server refuses its own maker, an approver
// too new to approve, and a draft changed since it was sent; the screen only words those refusals.
import { formatMoment } from '@radcore/lib-common';
import { getPriceListChanges } from '@radcore/lib-sales/contract';
import { useState } from 'react';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import type { PendingApproval as Pending } from '../types.ts';
import { listPending, who, Review } from './review.tsx';

/** The list a request is for, read with the same query the review shows its changes with. */
function ListName({ versionId }: { versionId: string }) {
  return useApiQuery(getPriceListChanges, { id: versionId }).data?.name ?? '…';
}

/** "Review", named for its list so each row's button says which. */
function ReviewButton({ request, pressed, onPress }: { request: Pending; pressed: boolean; onPress: () => void }) {
  const name = useApiQuery(getPriceListChanges, { id: request.recordId }).data?.name ?? '';
  return (
    <button type="button" className="kit-button" aria-pressed={pressed} onClick={onPress}
      aria-label={t('admin.approvals.openFor', { name, who: who(request.requestedBy) })}>{t('admin.approvals.open')}</button>
  );
}

export default function PriceApprovalsPage() {
  const list = useApiList(listPending, { filter: {} });
  const [open, setOpen] = useState<Pending | null>(null);
  const columns: Column<Pending>[] = [
    { id: 'list', header: t('admin.approvals.col.list'), cell: (r) => <ListName versionId={r.recordId} /> },
    { id: 'when', header: t('admin.approvals.col.when'), cell: (r) => formatMoment(r.requestedAt) },
    { id: 'who', header: t('admin.approvals.col.who'), cell: (r) => who(r.requestedBy) },
    { id: 'open', header: t('admin.users.col.actions'),
      cell: (r) => <ReviewButton request={r} pressed={open?.id === r.id} onPress={() => setOpen(r)} /> },
  ];
  return (
    <>
      <h1>{t('admin.approvals.title')}</h1>
      <p>{t('admin.approvals.intro')}</p>
      <DataTable caption={t('admin.approvals.caption')} columns={columns} rowKey={(r) => r.id} list={list} empty={t('admin.approvals.empty')} />
      {open === null ? null : <Review key={open.id} request={open} />}
    </>
  );
}
