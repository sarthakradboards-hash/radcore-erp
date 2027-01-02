'use client';
// Sales approvals (RAD-125 on RAD-38's approval routes): what is waiting for someone other than its sender, oldest first,
// one queue for each kind the person may decide: the overrides of an order's, a delivery's or an invoice's checks
// (sales:override), and credit notes (credit_notes:approve, which posts them). Both keys the server grants only to a session
// signed in with the second factor. A request opens its document, shows what the checks found, and approves exactly the
// version shown or rejects it with a reason. The server refuses its own sender, an approver too new, and a document changed
// since it was sent; the screen only words those refusals.
import { formatMoment, formatMoney } from '@radcore/lib-common';
import Link from 'next/link';
import { useState } from 'react';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { about, costWords } from '../../approvals/about.tsx';
import './approvals.css';
import { GoodsBackTo } from '../credit-notes/goods-back-to.tsx';
import { KINDS, type Kind, type Pending, who, Review } from './review.tsx';

function Queue({ kind }: { kind: Kind }) {
  const list = useApiList(kind.approval.listPending, { filter: {} });
  const [open, setOpen] = useState<Pending | null>(null);
  const doc = t(`sales.approvals.doc.${kind.key}`);
  const columns: Column<Pending>[] = [
    { id: 'doc', header: t('sales.approvals.col.document'), cell: (r) => (kind.key === 'swap' ? r.about?.ref ?? doc
      : <><Link className="sales-approvals-link" href={kind.href(r.recordId)}>{kind.key === 'order' && r.about?.ref != null
        ? t('sales.approvals.open.job', { ref: r.about.ref }) : t('sales.approvals.open.doc', { doc })}</Link>
        {kind.key === 'credit' ? <> <GoodsBackTo id={r.recordId} /></> : null}
        {r.about === null ? null : <div>{[about(kind.waiting, r).title, r.about.amount == null ? null : formatMoney(r.about.amount)].filter((x) => x !== null).join(', ')}</div>}
        {costWords(r.about?.why ?? []).map((w) => <div key={w}>{w}</div>)}</>) },
    { id: 'when', header: t('sales.approvals.col.when'), cell: (r) => formatMoment(r.requestedAt) },
    { id: 'who', header: t('sales.approvals.col.who'), cell: (r) => who(r.requestedBy) },
    { id: 'review', header: t('admin.users.col.actions'), cell: (r) => (
      <button type="button" className="kit-button" aria-pressed={open?.id === r.id} onClick={() => setOpen(r)}
        aria-label={t('sales.approvals.review.for', { doc: kind.key === 'order' && r.about?.ref != null ? t('sales.approvals.doc.workshopBill') : doc, who: who(r.requestedBy) })}>{t('sales.approvals.review')}</button>
    ) },
  ];
  return (
    <section aria-labelledby={`q-${kind.key}`}>
      <h2 id={`q-${kind.key}`} className="visually-hidden">{t(`sales.approvals.kind.${kind.key}`)}</h2>
      <DataTable caption={t(`sales.approvals.kind.${kind.key}`)} columns={columns} rowKey={(r) => r.id} list={list} empty={t('sales.approvals.empty')} />
      {open === null ? null : <Review key={open.id} kind={kind} request={open} />}
    </section>
  );
}

export default function SalesApprovalsPage() {
  const { permissions } = useMe();
  const mine = KINDS.filter((k) => permissions.includes(k.perm));
  return (
    <>
      <h1>{t('sales.approvals.title')}</h1>
      <p>{t('sales.approvals.intro')}</p>
      {mine.length === 0 ? <p>{t('sales.approvals.none')}</p> : mine.map((k) => <Queue key={k.key} kind={k} />)}
    </>
  );
}
