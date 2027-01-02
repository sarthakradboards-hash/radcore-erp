'use client';
// A manual journal under review (D-106): its own approvals page and Approvals both open it from here.
import { formatDate, formatMoney } from '@radcore/lib-common';
import { listAccounts, listJournal, listOwnJournalRequests, manualJournalApproval } from '@radcore/lib-accounts/contract';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ApprovalReview, onScreen } from '../../../approval-review.tsx';
import { JOURNAL_MESSAGES } from '../../shared.tsx';

type Pending = { id: string; requestedAt: string; requestedBy: { displayName: string | null } };
export const who = (p: Pending['requestedBy']) => p.displayName ?? t('books.expense.someone');

const CODES = ['own_request', 'approver_too_new', 'version_changed', 'not_pending'] as const;
const MESSAGES = { ...JOURNAL_MESSAGES, ...Object.fromEntries(CODES.map((c) => [c, t(`books.jv.approvals.err.${c}`)])) };

type Line = { accountId: string; debit?: string; credit?: string };
type Version = { businessDate: string; reason: string; lines: Line[] };
const readVersion = (v: unknown): Version | null => {
  const r = v as Partial<Version> | null;
  return r !== null && typeof r === 'object' && typeof r.businessDate === 'string' && typeof r.reason === 'string' && Array.isArray(r.lines)
    ? (r as Version) : null;
};

export function Review({ request }: { request: Pending }) {
  const accounts = useApiQuery(listAccounts, {});
  const name = (id: string) => accounts.data?.items.find((a) => a.id === id)?.name ?? id;
  return (
    <ApprovalReview approval={manualJournalApproval} id={request.id} refresh={[listJournal, listOwnJournalRequests]} p="books.jv.approvals" who={who}
      messages={MESSAGES} focus refused={(e) => e} mayApprove={(a) => readVersion(a.version) !== null && onScreen(accounts)}>
      {(a) => {
        const v = readVersion(a.version);
        if (accounts.error !== null || v === null) return <p role="alert" className="kit-form-alert">{t('books.jv.approvals.unreadable')}</p>;
        if (accounts.data === undefined) return <p>{t('loading')}</p>;
        return (
          <dl className="admin-facts" aria-label={t('books.jv.approvals.figures')}>
            <dt>{t('books.journal.date')}</dt><dd>{formatDate(v.businessDate)}</dd>
            <dt>{t('books.reason')}</dt><dd>{v.reason}</dd>
            {v.lines.map((l, i) => (
              // The lines never move, so their place is their key.
              <div key={i} style={{ display: 'contents' }}>
                <dt>{name(l.accountId)}</dt>
                <dd>{l.debit === undefined ? t('books.entry.credit.word') : t('books.entry.debit.word')} {formatMoney(l.debit ?? l.credit ?? '0')}</dd>
              </div>
            ))}
          </dl>
        );
      }}
    </ApprovalReview>
  );
}
