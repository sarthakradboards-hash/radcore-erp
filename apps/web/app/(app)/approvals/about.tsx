'use client';
// What a waiting request is about, in words (RAD-272): from the pending list's `about`, which is null for a person who
// may decide the request but may not read its record.
import { financialYear, formatDate, formatMoment, formatMoney } from '@radcore/lib-common';
import type { approvalContracts } from '@radcore/lib-platform/contract';
import type { z } from 'zod';
import { t } from '../../../lib/i18n/index.ts';
import { issueWords } from '../sales/issue-words.ts';
import { GoodsBackTo } from '../sales/credit-notes/goods-back-to.tsx';
import { monthText } from '../../../lib/month.ts';
import { dated } from '../../../components/ui/dated.tsx';

export type Row = z.output<ReturnType<typeof approvalContracts<string>>['listPending']['output']>['items'][number];
type Why = NonNullable<Row['about']>['why'][number];
type Key = Parameters<typeof t>[0];

/** Kinds with one reason for waiting, whatever the record says. */
const FIXED = ['purchaseOrder', 'purchaseBill', 'expenseCash', 'cashLimit', 'supplierPayment'];
/** What a number that isn't the record's own belongs to. */
const REFS = ['overrideOrder', 'overrideDelivery', 'creditNote', 'purchaseBill', 'expenseCash'];

function reason(key: string, w: Why, date: string | null): string {
  switch (key) {
    case 'creditNote':
      return w.code === 'refund' ? t('approvals.why.refund', { amount: formatMoney(w.amount ?? '0') }) : t('approvals.why.late');
    case 'cashLimit': case 'supplierPayment': return t(`books.pay.kind.short.${w.code}` as Key);
    case 'filingUndo': return t(`gst.fil.return.${w.code}` as Key);
    case 'openingBalances': return t(`books.opening.kind.${w.code}` as Key);
    case 'periodUnlock':
      return w.code === 'reopen_year' && date !== null ? t('books.unlocks.kind.reopen_year', { year: financialYear(date).label }) : t('books.unlocks.kind.move_back');
    default:
      if (w.code === 'below_cost' && w.amount !== null) return t('approvals.why.below_cost', { amount: formatMoney(w.amount) });
      if (w.code === 'no_credit') return w.amount === null ? t('approvals.why.no_credit') : t('approvals.why.no_credit.owing', { amount: formatMoney(w.amount) });
      return w.code === 'over_limit' && w.amount !== null ? t('approvals.why.over_limit', { amount: formatMoney(w.amount) }) : issueWords(w.code);
  }
}

/** "Below cost of ₹x", for each cost the row carries: the server gives one only to who may see costs. */
export const costWords = (why: readonly Why[]) => why.flatMap((w) => (w.code === 'below_cost' && w.amount !== null
  ? [t('approvals.why.below_cost', { amount: formatMoney(w.amount) })] : []));

export const who = (r: Row) => r.requestedBy.displayName ?? '—';

/** What the request is (name, kind, number, date), as far as this person may see it. */
export function about(kind: string, row: Row) {
  const a = row.about;
  // A cash entry is named by what it is (receipt, payment or refund), which is then not said again as its reason.
  const cash = kind === 'cashLimit' || kind === 'supplierPayment' ? a?.why[0] : undefined;
  // An order's row has a ref only when it is a workshop bill: its job.
  const doc = kind === 'overrideOrder' && a !== null && a.ref !== null ? t('approvals.doc.workshopBill')
    : cash === undefined ? t(`approvals.doc.${kind}` as Key) : reason(kind, cash, null);
  if (a === null) return { doc, cash, line: '', title: doc };
  const ref = a.ref === null ? null : REFS.includes(kind) ? t(`approvals.ref.${kind}` as Key, { ref: a.ref }) : a.ref;
  const date = a.date === null ? null : kind === 'filingUndo' || kind === 'payrollMonth' ? monthText(a.date) : formatDate(a.date);
  const parts = [a.name === null ? null : doc, ref, date].filter((x) => x !== null).join(', ');
  // With no name the line can start at the number's words ("supplier’s invoice …"), so it takes a capital.
  const line = parts.charAt(0).toUpperCase() + parts.slice(1);
  return { doc, cash, line, title: [a.name, doc, ref, date].filter((x) => x !== null).join(', ') };
}

export function About({ kind, row }: { kind: string; row: Row }) {
  const a = row.about;
  const { doc, cash, line } = about(kind, row);
  const asked = <span className="approvals-asked">{dated(t('approvals.asked', { who: who(row), when: formatMoment(row.requestedAt) }))}</span>;
  if (a === null) {
    return <div className="approvals-what"><strong>{doc}</strong><span>{row.blocked ?? t('approvals.hidden')}</span>{asked}</div>;
  }
  const why = [...(FIXED.includes(kind) ? [t(`approvals.fixed.${kind}` as Key)] : []), ...a.why.filter((w) => w !== cash).map((w) => reason(kind, w, a.date))];
  return (
    <div className="approvals-what">
      <strong>{a.name ?? doc}</strong>
      {line === '' ? null : <span>{line}</span>}
      {why.length === 0 ? null : <span>{why.join('; ')}</span>}
      {a.note === null ? null : <span>{a.note}</span>}
      {kind === 'creditNote' ? <GoodsBackTo id={row.recordId} /> : null}
      {asked}
    </div>
  );
}
