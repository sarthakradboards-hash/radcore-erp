'use client';
// Approvals (RAD-253): everything waiting for a yes that this person may give, one table per kind, oldest first. It only
// lists who asked and when, and links: each is decided on its own page, where what changes is shown and checked.
import { formatMoment } from '@radcore/lib-common';
import Link from 'next/link';
import { useMe } from '../../../components/shell/session-provider.tsx';
import { DataTable } from '../../../components/ui/table/data-table.tsx';
import { useApiList, useApiQuery } from '../../../lib/api/query.ts';
import { t } from '../../../lib/i18n/index.ts';
import { kindsFor, type ApprovalKind } from '../approval-kinds.ts';

const name = (kind: ApprovalKind) => t(`home.waiting.${kind.key}` as 'home.waiting.quotesDraft');

function Requests({ kind }: { kind: ApprovalKind }) {
  const list = useApiList(kind.approval.listPending, { filter: {} });
  return (
    <DataTable caption={name(kind)} rowKey={(r) => r.id} list={list} empty={t('approvals.none')} columns={[
      { id: 'when', header: t('approvals.col.when'), cell: (r) => formatMoment(r.requestedAt) },
      { id: 'who', header: t('approvals.col.who'), cell: (r) => r.requestedBy.displayName ?? '—' },
      { id: 'open', header: t('approvals.col.actions'), cell: (r) => (
        <Link className="kit-button" href={kind.record?.(r.recordId) ?? kind.href} aria-label={t('approvals.open.for', {
          kind: name(kind), n: String(list.items.findIndex((x) => x.id === r.id) + 1), who: r.requestedBy.displayName ?? '—', when: formatMoment(r.requestedAt),
        })}>{t('approvals.open')}</Link>
      ) },
    ]} />
  );
}

/** A kind with nothing waiting draws nothing; one that can't be counted says so, and the others still show. */
function Kind({ kind }: { kind: ApprovalKind }) {
  const q = useApiQuery(kind.approval.countPending, {} as never);
  if (q.error !== null) return <p role="alert" className="kit-form-alert">{t('approvals.failed', { kind: name(kind) })}</p>;
  if (q.data === undefined) return <p>{t('loading')}</p>;
  return (q.data as { pending: number }).pending === 0 ? null : <Requests kind={kind} />;
}

export default function ApprovalsPage() {
  const { permissions } = useMe();
  const mine = kindsFor(permissions);
  // Its queue is left out without pay:read, so a waiting month mustn't read as nothing waiting.
  const monthHidden = permissions.includes('payroll:approve') && !permissions.includes('pay:read');
  return (
    <>
      <h1>{t('approvals.title')}</h1>
      <p>{t('approvals.intro')}</p>
      {monthHidden ? <p className="admin-notice">{t('hr.err.pay_read_needed')}</p> : null}
      {mine.length === 0 ? <p>{t('approvals.cannot')}</p> : (
        <div className="approvals">
          {mine.map((k) => <Kind key={k.key} kind={k} />)}
          <p className="approvals-none">{t('approvals.none')}</p>
        </div>
      )}
    </>
  );
}
