'use client';
// One day of the parallel month (RAD-170 on RAD-167's #766), under reports:read: where the compare stands, what's
// wrong with a refused file, and each figure of both sides. Purchase and stock values come masked without cost:read.
import { HomeLink, PageState } from '../../../../../../components/ui/page-state.tsx';
import { getDayContract, listFiguresContract } from '@radcore/lib-accounts/contract';
import { formatDate, formatMoment } from '@radcore/lib-common';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { z } from 'zod';
import { useMe } from '../../../../../../components/shell/session-provider.tsx';
import { Pii } from '../../../../../../components/ui/masked.tsx';
import { Missing } from '../../../../../../components/ui/record/record.tsx';
import { DataTable, type Column } from '../../../../../../components/ui/table/data-table.tsx';
import { useApiList, useApiQuery } from '../../../../../../lib/api/query.ts';
import { t } from '../../../../../../lib/i18n/index.ts';
import '../../../../admin/admin.css';
import { PROBLEMS_KEPT } from '../../import-values.ts';
import { amountText, fileName, figureText, issueText, signedBy, statusText, type FileKind } from '../compare-values.ts';
import { MarkDay, ReasonForm } from './signoff.tsx';

type Row = z.output<typeof listFiguresContract.output>['items'][number];

const Amount = ({ row, v }: { row: Row; v: Row['vyapar'] }) => {
  if (v === null) return '';
  const x = amountText(row.figure, v);
  return typeof x === 'string' ? x : <Pii value={x} />;
};

const columns: Column<Row>[] = [
  { id: 'figure', header: t('books.compare.col.figure'), cell: (r) => figureText(r.figure) },
  { id: 'name', header: t('books.compare.col.name'), cell: (r) => r.name },
  { id: 'vyapar', header: t('books.compare.col.vyapar'), numeric: true, cell: (r) => <Amount row={r} v={r.vyapar} /> },
  { id: 'radcore', header: t('books.compare.col.radcore'), numeric: true, cell: (r) => <Amount row={r} v={r.radcore} /> },
  { id: 'difference', header: t('books.compare.col.difference'), numeric: true, cell: (r) => <Amount row={r} v={r.difference} /> },
  { id: 'issue', header: t('books.compare.col.issue'), // "Only in …" says it all; its detail only repeats it.
    cell: (r) => (r.issue?.startsWith('only_') === true ? issueText(r.issue) : [issueText(r.issue), r.detail].filter(Boolean).join(': ')) },
  { id: 'reason', header: t('books.compare.col.reason'), cell: (r) => r.reason ?? (r.needsReason ? t('books.compare.reason.needed') : '') },
];

/** `explain`: the day takes reasons from this person now; `stock`: the stock value row while it needs one. */
function Figures({ date, comparedAt, explain, stock }: { date: string; comparedAt: string; explain: boolean; stock: Row | null }) {
  const [unexplained, setUnexplained] = useState(false);
  const list = useApiList(listFiguresContract, { date, filter: unexplained ? { unexplained } : {} });
  // The rows stay on screen while the day is compared again, so a newer compare has to be read.
  const { refetch } = list;
  const read = useRef(comparedAt);
  useEffect(() => {
    if (read.current === comparedAt) return;
    read.current = comparedAt;
    refetch();
  }, [comparedAt, refetch]);
  return (
    <>
      <div className="kit-field kit-check">
        <span className="kit-check-row">
          <input id="unexplained" type="checkbox" checked={unexplained} onChange={(e) => setUnexplained(e.currentTarget.checked)} />
          <label htmlFor="unexplained">{t('books.compare.onlyUnexplained')}</label>
        </span>
      </div>
      <DataTable caption={t('books.compare.figures')} columns={columns} rowKey={(r) => r.id} list={list}
        {...(explain ? { withTicked: (rows: readonly Row[], clear: () => void) => <ReasonForm date={date} rows={rows} stock={stock} onSaved={clear} /> } : {})}
        empty={t(unexplained ? 'books.compare.figures.explained' : 'books.compare.figures.empty')} />
    </>
  );
}

export default function CompareDayPage() {
  const { date } = useParams<{ date: string }>();
  const { permissions } = useMe();
  const mayRead = permissions.includes('reports:read');
  // Nobody explains or marks what they can't see, so both need cost:read too.
  const mayWrite = permissions.includes('migration:write') && permissions.includes('cost:read');
  const [settled, setSettled] = useState(false);
  const q = useApiQuery(getDayContract, { date }, { enabled: mayRead, ...(settled ? {} : { refetchInterval: 2000 }) });
  const d = q.data;
  // Comparing moves here from the list, so the heading takes the focus the button had.
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = d !== undefined;
  useEffect(() => { if (shown) heading.current?.focus(); }, [shown]);
  // Polls only while the worker has it queued (state set while rendering, as the import steps do).
  if (d !== undefined && settled !== (d.status !== 'queued')) setSettled(d.status !== 'queued');
  const back = <p><Link href="/accounts/vyapar/compare">{t('books.compare.back')}</Link></p>;
  if (!mayRead) return <PageState title={t('state.noAccess')} action={<HomeLink />}><p>{t('books.compare.noRead')}</p></PageState>;
  if (d === undefined) return q.error === null ? <p>{t('loading')}</p> : <Missing back={back} text={t('books.compare.missing')} error={q.error} retry={q.refetch} />;
  return (
    <>
      <h1 ref={heading} tabIndex={-1}>{t('books.compare.day', { date: formatDate(d.date) })}</h1>
      <p role="status">{statusText(d.status)}</p>
      {d.problems.length === 0 ? null : (
        <ul aria-label={t('books.vyapar.problems')}>
          {d.problems.map((p, n) => (
            <li key={`${p.file}-${p.row}-${n}`}>
              {[p.file === '' ? '' : fileName(p.file as FileKind), p.row === 0 ? '' : t('books.compare.row', { n: String(p.row) }), p.column, p.message]
                .filter(Boolean).join(', ')}
            </li>
          ))}
        </ul>
      )}
      {d.problems.length < PROBLEMS_KEPT ? null : <p>{t('books.vyapar.problems.first', { n: String(PROBLEMS_KEPT) })}</p>}
      {/* A day queued again or refused keeps its last good compare, said to be that. */}
      {d.comparedAt === null ? null : (
        <>
          {d.status === 'compared' ? null : <p>{t('books.compare.earlier', { when: formatMoment(d.comparedAt) })}</p>}
          <dl className="admin-facts">
            <dt>{t('books.compare.comparedAt')}</dt><dd>{formatMoment(d.comparedAt)}</dd>
            <dt>{t('books.compare.differences')}</dt><dd>{d.differences}</dd>
            <dt>{t('books.compare.unexplained')}</dt><dd>{d.unexplained}</dd>
            {d.stockValue === null ? null : (
              <>
                <dt>{t('books.compare.stockVyapar')}</dt><dd><Amount row={d.stockValue} v={d.stockValue.vyapar} /></dd>
                <dt>{t('books.compare.stockRadcore')}</dt><dd><Amount row={d.stockValue} v={d.stockValue.radcore} /></dd>
                <dt>{t('books.compare.stockDifference')}</dt><dd><Amount row={d.stockValue} v={d.stockValue.difference} /></dd>
                {d.stockValue.reason === null ? null : <><dt>{t('books.compare.stockReason')}</dt><dd>{d.stockValue.reason}</dd></>}
              </>
            )}
            {d.reconciledAt === null ? null : <><dt>{t('books.compare.reconciledBy')}</dt><dd>{signedBy(d.reconciledBy, d.reconciledAt)}</dd></>}
            {d.signedAt === null ? null : <><dt>{t('books.compare.signedBy')}</dt><dd>{signedBy(d.signedBy, d.signedAt)}</dd></>}
          </dl>
          {d.reconciledAt === null || d.signedAt !== null ? null : <p>{t('books.compare.clears')}</p>}
          {permissions.includes('migration:write') && !permissions.includes('cost:read') ? <p>{t('books.compare.noCost')}</p> : null}
          {mayWrite && d.status === 'compared' && d.reconciledAt === null ? <MarkDay date={date} onMarked={() => heading.current?.focus()} /> : null}
          <Figures date={date} comparedAt={d.comparedAt} explain={mayWrite && d.status === 'compared' && d.signedAt === null}
            stock={d.stockValue?.needsReason === true ? d.stockValue : null} />
        </>
      )}
    </>
  );
}
