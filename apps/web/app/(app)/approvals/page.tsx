'use client';
// Approvals (RAD-253, RAD-272): everything waiting for a yes that this person may give, one table per kind, oldest first.
// Each row says what is being approved, and Review opens here the same panel, with the same checks, as the kind's own page.
import { formatMoney } from '@radcore/lib-common';
import Link from 'next/link';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useMe } from '../../../components/shell/session-provider.tsx';
import { announce } from '../../../components/ui/live-region.tsx';
import { PageHead } from '../../../components/ui/page/page-head.tsx';
import { Table } from '../../../components/ui/table/table.tsx';
import { useApiList, useApiQuery } from '../../../lib/api/query.ts';
import { t } from '../../../lib/i18n/index.ts';
import { kindsFor, type ApprovalKind } from '../approval-kinds.ts';
import { DecidedContext } from '../approval-review.tsx';
import { about, About, who, type Row } from './about.tsx';
import { recordPath, reviewFor } from './reviews.tsx';

const name = (kind: ApprovalKind) => t(`home.waiting.${kind.key}` as 'home.waiting.quotesDraft');
type Open = { kind: string; row: Row } | null;
type Outcome = { said: string; what: string; href: string | undefined };

/** The open request left the list. This person's own decision closes its card; anyone else's is said, and the card stays,
 *  with whatever was typed, until they close it. */
function Gone({ approval, id, card, close }: { approval: ApprovalKind['approval']; id: string; card: RefObject<HTMLDivElement | null>; close: () => void }) {
  const { user } = useMe();
  const q = useApiQuery(approval.getApproval, { id });
  const notice = useRef<HTMLDivElement>(null);
  const own = !q.isFetching && q.data?.decidedBy?.id === user.id;
  const status = q.data?.status;
  const said = q.isFetching || own ? null : t(status === 'approved' || status === 'rejected' ? `approvals.elsewhere.${status}` : 'approvals.elsewhere.gone');
  useEffect(() => { if (own) close(); }, [own, close]);
  useEffect(() => {
    if (said === null) return;
    announce(said);
    // An open dialog keeps the keyboard, and so does anything outside this card.
    if (document.activeElement === document.body || card.current?.contains(document.activeElement) === true) notice.current?.focus();
  }, [said, card]);
  if (said === null) return null;
  return (
    <div ref={notice} tabIndex={-1} className="admin-notice">
      <p>{said}</p>
      <button type="button" className="kit-button" onClick={close}>{t('approvals.close')}</button>
    </div>
  );
}

/** The opened request on a card headed by whose it is, what it is and how much; the keyboard goes to it. */
function Panel({ kind, row, gone, children }: { kind: string; row: Row; gone: (card: RefObject<HTMLDivElement | null>) => ReactNode; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // It can open far below its button (a phone, a long queue), so it is brought into view.
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
    panel.current?.scrollIntoView({ block: 'start' });
  }, []);
  return (
    <div ref={panel} tabIndex={-1} role="group" aria-labelledby={titleId} className="kit-card approvals-panel">
      <p id={titleId} className="approvals-panel-title">
        <strong>{about(kind, row).title}</strong>{row.about?.amount == null ? null : <strong>{formatMoney(row.about.amount)}</strong>}
      </p>
      {gone(panel)}
      {children}
    </div>
  );
}

/** A kind with nothing waiting draws nothing; one that can't be read says so, and the others still show. */
function Kind({ kind, open, setOpen, setOutcome, heading }: {
  kind: ApprovalKind; open: Open; setOpen: (o: Open) => void; setOutcome: (o: Outcome) => void; heading: RefObject<HTMLHeadingElement | null>;
}) {
  const list = useApiList(kind.approval.listPending, { filter: {} });
  const review = reviewFor(kind.key, useMe().permissions);
  const table = useRef<HTMLDivElement>(null);
  const mine = open?.kind === kind.key ? open.row : null;
  // A decided request leaves the list.
  const gone = mine !== null && !list.isPending && list.error === null && !list.items.some((r) => r.id === mine.id);
  const left = list.items.length;
  // Its card closes and the keyboard goes to the table, or the heading if that went too.
  const close = useCallback(() => {
    setOpen(null);
    // After the decision's dialog has closed and given focus back.
    setTimeout(() => (table.current?.querySelector<HTMLElement>('.kit-table-scroll') ?? heading.current)?.focus(), 50);
  }, [setOpen, heading]);
  if (list.error !== null && left === 0) return <p role="alert" className="kit-form-alert">{t('approvals.failed', { kind: name(kind) })}</p>;
  if (list.isPending) return <p>{t('loading')}</p>;
  if (left === 0 && mine === null) return null;
  const label = (r: Row, words: 'approvals.open.for' | 'approvals.review.for' | 'approvals.close.for') =>
    t(words, { kind: name(kind), n: String(list.items.findIndex((x) => x.id === r.id) + 1), who: who(r) });
  return (
    <div ref={table}>
      {left === 0 ? null : (<>
      <h2>{t(`approvals.section.${kind.key}` as 'approvals.section.cashLimit', { count: String(left) })}</h2>
      {/* A plain table: each request is decided by itself, so there is nothing to tick. The queue is one page. */}
      <Table stack caption={name(kind)} rows={list.items} rowKey={(r) => r.id} columns={[
        { header: t('approvals.col.what'), cell: (r) => <About kind={kind.key} row={r} /> },
        { header: t('approvals.col.amount'), numeric: true, cell: (r) => (r.about?.amount == null ? '' : formatMoney(r.about.amount)) },
        { header: t('approvals.col.actions'), cell: (r) => (review === undefined ? (
          <Link className="kit-button" href={kind.record?.(r.recordId) ?? kind.href} aria-label={label(r, 'approvals.open.for')}>{t('approvals.open')}</Link>
        ) : (
          <button type="button" className="kit-button" aria-expanded={mine?.id === r.id}
            aria-label={label(r, mine?.id === r.id ? 'approvals.close.for' : 'approvals.review.for')}
            onClick={(e) => {
              // A WebKit click doesn't focus a button, and Close leaves the keyboard here.
              e.currentTarget.focus();
              setOpen(mine?.id === r.id ? null : { kind: kind.key, row: r });
            }}>{t(mine?.id === r.id ? 'approvals.close' : 'approvals.review')}</button>
        )) },
      ]} />
      </>)}
      {mine === null || review === undefined ? null : (
        // The record is linked only for a person who may read it, which is when the server says what it is about.
        <DecidedContext.Provider key={mine.id}
          value={(said) => setOutcome({ said, what: about(kind.key, mine).title, href: mine.about === null ? undefined : recordPath(kind.key, mine.recordId) })}>
          <Panel kind={kind.key} row={mine} gone={(card) => (gone ? <Gone approval={kind.approval} id={mine.id} card={card} close={close} /> : null)}>
            {review(mine)}
          </Panel>
        </DecidedContext.Provider>
      )}
    </div>
  );
}

export default function ApprovalsPage() {
  const { permissions } = useMe();
  const mine = kindsFor(permissions);
  // One Review open at a time across the page.
  const [open, setOpen] = useState<Open>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // The last decision's words stay on the page until the next one; the corner message goes after a few seconds.
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // Its queue is left out without pay:read, so a waiting month mustn't read as nothing waiting.
  const monthHidden = permissions.includes('payroll:approve') && !permissions.includes('pay:read');
  return (
    <>
      <PageHead title={t('approvals.title')} intro={t('approvals.intro')} heading={heading} />
      {monthHidden ? <p className="admin-notice">{t('hr.err.pay_read_needed')}</p> : null}
      {outcome === null ? null : (
        <div className="admin-notice approvals-outcome">
          <p>{outcome.said}</p>
          <p>{outcome.what} {outcome.href === undefined ? null : <Link href={outcome.href} aria-label={`${t('approvals.open')}: ${outcome.what}`}>{t('approvals.open')}</Link>}</p>
        </div>
      )}
      {mine.length === 0 ? <p>{t('approvals.cannot')}</p> : (
        <div className="approvals">
          {mine.map((k) => <Kind key={k.key} kind={k} open={open} setOpen={setOpen} setOutcome={setOutcome} heading={heading} />)}
          <p className="approvals-none">{t('approvals.none')}</p>
        </div>
      )}
    </>
  );
}
