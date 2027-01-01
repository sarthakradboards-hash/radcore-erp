'use client';
// To pay (RAD-274): every supplier with a balance or an open bill, the most overdue first. reports:read. Each opens the
// supplier's open bills; the totals are the whole side's, whatever the filter, and agree with the payables ageing.
import { listToPay } from '@radcore/lib-accounts/contract';
import { dec, formatDate, formatMoney } from '@radcore/lib-common';
import Link from 'next/link';
import type { z } from 'zod';
import { PageHead } from '../../../../components/ui/page/page-head.tsx';
import { CountCards } from '../../../../components/ui/record/record.tsx';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiList } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { ChoiceSelect } from '../../admin/shared.tsx';
import { chooseInUrl, useShowFromUrl } from '../../show-from-url.ts';
import { owedCards } from './owed-cards.ts';
import './to-pay.css';

type Page = z.output<typeof listToPay.output>;
type Row = Page['items'][number];
const DUE = ['overdue', 'week'] as const;

/** A phone's second line: what the columns left out there say, each with its label and never broken mid-way. */
function Line({ r }: { r: Row }) {
  return (
    <span className="to-pay-line">
      <span>{t('books.toPay.col.overdue')} {formatMoney(r.overdue)}</span> · <span>{t('books.toPay.line.week')} {formatMoney(r.dueThisWeek)}</span>
      {dec(r.notOnABill).isZero() ? null : <> · <span>{t('books.toPay.notOnBill')} {formatMoney(r.notOnABill)}</span></>}
      {dec(r.advances).isZero() ? null : <> · <span>{t('books.toPay.line.advances')} {formatMoney(r.advances)}</span></>}
      {r.oldestDue === null ? null : <> · <span>{t('books.toPay.line.oldest')} {formatDate(r.oldestDue)}</span></>}
    </span>
  );
}

const columns: Column<Row>[] = [
  { id: 'supplier', header: t('books.toPay.col.supplier'), cell: (r) => <Link href={`/accounts/to-pay/${r.partyId}`}>{r.name}</Link> },
  { id: 'owed', header: t('books.toPay.col.owed'), numeric: true, cell: (r) => <span className="to-pay-figure">{formatMoney(r.outstanding)}</span> },
  { id: 'overdue', header: t('books.toPay.col.overdue'), numeric: true, minor: true, cell: (r) => formatMoney(r.overdue) },
  { id: 'week', header: t('books.toPay.col.week'), numeric: true, minor: true, cell: (r) => formatMoney(r.dueThisWeek) },
  { id: 'notOnBill', header: t('books.toPay.notOnBill'), numeric: true, minor: true, cell: (r) => formatMoney(r.notOnABill) },
  { id: 'advances', header: t('books.toPay.advances'), numeric: true, minor: true, cell: (r) => formatMoney(r.advances) },
  { id: 'date', header: t('books.toPay.col.oldest'), minor: true, cell: (r) => (r.oldestDue === null ? '' : formatDate(r.oldestDue)) },
  { id: 'line', header: t('books.toPay.col.details'), cell: (r) => <Line r={r} /> },
];

export default function ToPayPage() {
  const due = useShowFromUrl(DUE, 'due');
  const list = useApiList(listToPay, { filter: due === 'all' ? {} : { due } });
  // Every page carries the same totals.
  const whole = list.pages[0] as Page | undefined;
  return (
    <div className="to-pay">
      <PageHead title={t('books.toPay.title')} intro={t('books.toPay.intro')} />
      {whole === undefined ? null : <CountCards label={t('books.toPay.totals')} cards={owedCards(whole.totals)} />}
      <p className="kit-field-hint">{t('books.toPay.notOnBill.note')}</p>
      <DataTable main filtersOn={due !== 'all'} caption={t('books.toPay.title')} columns={columns} rowKey={(r) => r.partyId} list={list}
        empty={due === 'all' ? t('books.toPay.empty') : t('kit.filter.none')}
        tools={<ChoiceSelect<(typeof DUE)[number] | 'all'> label={t('books.toPay.show')} value={due} onChange={(v) => chooseInUrl({ due: v })}
          options={[{ value: 'all', label: t('books.toPay.show.all') }, { value: 'overdue', label: t('books.toPay.col.overdue') },
            { value: 'week', label: t('books.toPay.col.week') }]} />} />
    </div>
  );
}
