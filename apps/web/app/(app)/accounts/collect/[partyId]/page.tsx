'use client';
// A customer's statement (RAD-126 on RAD-119's routes): what there is to collect from them today, their entries between two dates with
// the balance after each, their open bills, and their reminders. receivables:read. The statement opens on the financial year to date.
// Every figure is the server's: the balances, what is open on a bill and whether it is overdue.
import { dateString, financialYear, formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import { getPartyStatement } from '@radcore/lib-accounts/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useId, useState } from 'react';
import { z } from 'zod';
import { TextField } from '../../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../../components/ui/form/form.tsx';
import { Missing } from '../../../../../components/ui/record/record.tsx';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { Table } from '../../../../../components/ui/table/table.tsx';
import { t } from '../../../../../lib/i18n/index.ts';
import { kindText } from '../../shared.tsx';
import { documentHref } from '../document-href.ts';
import { Reminders } from './reminders.tsx';

const range = z.object({ from: dateString(), to: dateString() })
  .refine((r) => r.from <= r.to, { error: t('books.collect.st.err.range'), path: ['to'] });

const documentCell = (table: string, id: string, number: string | null) => {
  const href = documentHref(table, id);
  return number === null ? '' : href === null ? number : <Link href={href}>{number}</Link>;
};

type Line = z.output<typeof getPartyStatement.output>['lines'][number];
type StatementRow = { key: string; balance: string } & ({ line: Line; words?: undefined } | { words: string; line?: undefined });

export default function PartyStatementPage() {
  const { partyId } = useParams<{ partyId: string }>();
  const today = indiaDate(new Date());
  const [applied, setApplied] = useState({ from: financialYear(today).start, to: today });
  const q = useApiQuery(getPartyStatement, { id: partyId, ...applied });
  const entriesId = useId();
  const billsId = useId();
  const back = <p><Link href="/accounts/collect">{t('books.collect.st.back')}</Link></p>;
  if (q.error !== null) return <Missing back={back} text={t('books.collect.st.missing')} error={q.error} retry={q.refetch} />;
  const s = q.data;
  if (s === undefined) return <>{back}<p>{t('loading')}</p></>;
  const owed = s.toCollect;
  return (
    <>
      <h1>{t('books.collect.st.title', { party: s.party.name })}</h1>
      <p>{t('books.collect.st.days', { n: String(s.party.creditDays) })}</p>
      <dl className="admin-facts" aria-label={t('books.collect.st.owed')}>
        <dt>{t('books.collect.st.owes')}</dt><dd>{formatMoney(owed.outstanding)}</dd>
        <dt>{t('books.collect.st.overdue')}</dt><dd>{formatMoney(owed.overdue)}</dd>
        <dt>{t('books.collect.st.oldest')}</dt><dd>{owed.oldestDue === null ? '' : formatDate(owed.oldestDue)}</dd>
        <dt>{t('books.collect.st.notOnBill')}</dt><dd>{formatMoney(owed.notOnABill)}</dd>
      </dl>
      <p className="kit-field-hint">{t('books.collect.st.notOnBill.note')}</p>

      {/* No name on the section: the table's own region takes the heading's. */}
      <section>
        <h2 id={billsId}>{t('books.collect.bills')}</h2>
        {s.openBills.length === 0 ? <p>{t('books.collect.bills.none')}</p> : (
          <Table stack caption={<span className="visually-hidden">{t('books.collect.bills')}</span>} rows={s.openBills} rowKey={(b) => `${b.table}:${b.id}`} columns={[
            { header: t('books.collect.bills.col.document'), cell: (b) => documentCell(b.table, b.id, b.documentNumber ?? b.entryNumber) },
            { header: t('books.collect.bills.col.date'), cell: (b) => formatDate(b.date) },
            { header: t('books.collect.bills.col.due'), cell: (b) => formatDate(b.due) },
            { header: t('books.collect.bills.col.amount'), numeric: true, cell: (b) => formatMoney(b.amount) },
            { header: t('books.collect.bills.col.paid'), numeric: true, cell: (b) => formatMoney(b.paid) },
            { header: t('books.collect.bills.col.open'), numeric: true, cell: (b) => formatMoney(b.open) },
            { header: t('books.collect.bills.col.overdue'), cell: (b) => (b.overdue ? t('books.collect.yes') : t('books.collect.no')) },
          ]} />
        )}
      </section>

      <section>
        <h2 id={entriesId}>{t('books.collect.st.lines')}</h2>
        <Form aria-labelledby={entriesId} schema={range} filter defaultValues={applied} saved={false} onSubmit={async (r) => { setApplied(r); }}>
          <div className="admin-filters">
            <TextField name="from" label={t('books.collect.st.from')} type="date" />
            <TextField name="to" label={t('books.collect.st.to')} type="date" />
          </div>
          <SubmitButton>{t('books.collect.st.show')}</SubmitButton>
        </Form>
        {/* The opening and closing balances are rows too: their words stand where the date would. */}
        <Table<StatementRow> stack caption={<span className="visually-hidden">{t('books.collect.st.lines')}</span>} rowKey={(r) => r.key}
          rows={[{ key: 'opening', words: t('books.collect.st.opening', { date: formatDate(applied.from) }), balance: s.opening },
            ...s.lines.map((line) => ({ key: `${line.sourceTable}:${line.sourceId}:${line.entryNumber}`, line, balance: line.balance })),
            { key: 'closing', words: t('books.collect.st.closing', { date: formatDate(applied.to) }), balance: s.closing }]}
          columns={[
            { header: t('books.collect.st.col.date'), cell: (r) => (r.line === undefined ? r.words : formatDate(r.line.businessDate)) },
            { header: t('books.collect.st.col.entry'), cell: (r) => r.line?.entryNumber ?? '' },
            { header: t('books.collect.st.col.document'), cell: (r) => (r.line === undefined ? '' : documentCell(r.line.sourceTable, r.line.sourceId, r.line.documentNumber)) },
            { header: t('books.collect.st.col.kind'), cell: (r) => (r.line === undefined ? '' : kindText(r.line.kind)) },
            { header: t('books.collect.st.col.debit'), numeric: true, cell: (r) => (r.line === undefined ? '' : formatMoney(r.line.debit)) },
            { header: t('books.collect.st.col.credit'), numeric: true, cell: (r) => (r.line === undefined ? '' : formatMoney(r.line.credit)) },
            { header: t('books.collect.st.col.balance'), numeric: true, cell: (r) => formatMoney(r.balance) },
          ]} />
        {s.lines.length === 0 ? <p>{t('books.collect.st.none')}</p> : null}
      </section>

      <Reminders id={partyId} party={s.party.name} />
    </>
  );
}
