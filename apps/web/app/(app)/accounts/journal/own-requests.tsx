'use client';
// Your journals that haven't posted (D-106): each waits for a second person, or was refused, with why.
import { formatDate, formatMoney } from '@radcore/lib-common';
import { listOwnJournalRequests } from '@radcore/lib-accounts/contract';
import { ReadFailure } from '../../../../components/ui/page-state.tsx';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';

export function OwnRequests() {
  const q = useApiQuery(listOwnJournalRequests, {});
  if (q.data === undefined) return q.error === null ? null : <ReadFailure error={q.error} retry={q.refetch} />;
  if (q.data.items.length === 0) return null;
  return (
    <section aria-labelledby="own-journals" className="admin-notice">
      <h2 id="own-journals">{t('books.jv.own.title')}</h2>
      <ul>
        {q.data.items.map((r) => (
          <li key={r.id} style={{ overflowWrap: 'anywhere' }}>
            {t('books.jv.own.line', { date: formatDate(r.businessDate), amount: formatMoney(r.amount), reason: r.reason })}{' '}
            <strong>{r.rejection === null ? t('books.jv.own.waiting') : t('books.jv.own.refused', { why: r.rejection.reason ?? '' })}</strong>
          </li>
        ))}
      </ul>
    </section>
  );
}
