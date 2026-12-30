'use client';
// Stock approvals (RAD-144 on RAD-141's approval routes, RAD-38): counts and adjustments waiting for someone other than their
// maker, oldest first, under stock:approve. A request opens its document, then approves exactly the version shown, which
// posts it, or rejects it with a reason. The server refuses its own sender, an approver too new, a document changed since it
// was asked, and anything posting re-checks (stock, serials, chassis numbers); the screen only words those refusals.
import Link from 'next/link';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { t } from '../../../../lib/i18n/index.ts';
import { ApprovalQueue } from '../../approval-review.tsx';
import { KINDS, type Kind, who, Review } from './review.tsx';

function Queue({ kind }: { kind: Kind }) {
  return (
    <section aria-labelledby={`q-${kind.key}`}>
      <h2 id={`q-${kind.key}`}>{t(`stock.approvals.kind.${kind.key}`)}</h2>
      <ApprovalQueue approval={kind.approval} p="stock.approvals" caption={t(`stock.approvals.kind.${kind.key}`)} empty={t('stock.approvals.empty')}
        who={who} label={(r) => t('stock.approvals.review.for', { who: who(r.requestedBy) })}
        doc={{ id: 'doc', header: t('stock.approvals.col.doc'), cell: (r) => <Link href={kind.href(r.recordId)}>{t('stock.approvals.open')}</Link> }}>
        {(r) => <Review kind={kind} request={r} />}
      </ApprovalQueue>
    </section>
  );
}

export default function StockApprovalsPage() {
  const mayDecide = useMe().permissions.includes('stock:approve');
  return (
    <>
      <h1>{t('stock.approvals.title')}</h1>
      <p>{t('stock.approvals.intro')}</p>
      {mayDecide ? KINDS.map((k) => <Queue key={k.key} kind={k} />) : <p>{t('stock.approvals.none')}</p>}
    </>
  );
}
