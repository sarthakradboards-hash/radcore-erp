'use client';
// A board of columns by stage (RAD-122 leads, RAD-225 jobs): the column's heading and its four states (failed, loading,
// empty, the cards, "show more"), and the List / Board switch. The cards, and any drag between columns, are the screen's.
import { FailedNote } from '../page-state.tsx';
import Link from 'next/link';
import { useId, type HTMLAttributes, type ReactNode } from 'react';
import '../form/form.css'; // .kit-button
import './board.css';
import { t } from '../../../lib/i18n/index.ts';

export function ViewSwitch({ on, list, board }: { on: 'list' | 'board'; list: string; board: string }) {
  return (
    <nav aria-label={t('crm.view.label')} className="view-switch">
      <Link className="kit-button" href={list} aria-current={on === 'list' ? 'page' : undefined}>{t('crm.view.list')}</Link>
      <Link className="kit-button" href={board} aria-current={on === 'board' ? 'page' : undefined}>{t('crm.view.board')}</Link>
    </nav>
  );
}

export const Board = ({ children }: { children: ReactNode }) => <div className="board">{children}</div>;

export function BoardColumn({ stage, title, failed, pending, count, empty, more, head, over, section, tally = false, children }: {
  stage: string; title: string; failed: unknown; pending: boolean; count: number; empty: string;
  /** "Show more" for a column with a next page. */
  more?: { label: string; busy: boolean; onClick: () => void } | undefined;
  /** Under the heading, such as a quick add. */
  head?: ReactNode; over?: boolean; /** The count beside the heading, where every card of the stage is here. */ tally?: boolean; section?: HTMLAttributes<HTMLElement>; children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="board-column" data-stage={stage} data-over={over || undefined} {...section}>
      <div className="board-head">
        <h2 id={headingId} tabIndex={-1}>{title}</h2>
        {tally && failed === null && !pending ? <span className="kit-tab-n">{count}</span> : null}
      </div>
      {head}
      {failed !== null ? <FailedNote error={failed} />
        : pending ? <p>{t('loading')}</p>
        : count === 0 ? <p>{empty}</p> : <ol className="board-list">{children}</ol>}
      {more === undefined ? null : <button type="button" className="kit-button" disabled={more.busy} onClick={more.onClick}>{more.label}</button>}
    </section>
  );
}
