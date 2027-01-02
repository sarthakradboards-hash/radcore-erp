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
import { StackBox } from '../../../../../components/ui/table/table.tsx';
import { Missing } from '../../../../../components/ui/record/record.tsx';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { keepWhole } from '../../../../../components/ui/table/keep-whole.tsx';
import { t } from '../../../../../lib/i18n/index.ts';
import { kindText } from '../../shared.tsx';
import { documentHref } from '../document-href.ts';
import { useCustomerPayment } from '../../../sales/invoices/register-payment.tsx';
import { Reminders } from './reminders.tsx';

const range = z.object({ from: dateString(), to: dateString() })
  .refine((r) => r.from <= r.to, { error: t('books.collect.st.err.range'), path: ['to'] });

const documentCell = (table: string, id: string, number: string | null) => {
  const href = documentHref(table, id);
  return number === null ? '' : href === null ? keepWhole(number) : <Link href={href}>{keepWhole(number)}</Link>;
};

export default function PartyStatementPage() {
  const { partyId } = useParams<{ partyId: string }>();
  const today = indiaDate(new Date());
  const [applied, setApplied] = useState({ from: financialYear(today).start, to: today });
  const q = useApiQuery(getPartyStatement, { id: partyId, ...applied });
  const entriesId = useId();
  const billsId = useId();
  const payment = useCustomerPayment(partyId, q);
  const back = <p><Link href="/accounts/collect">{t('books.collect.st.back')}</Link></p>;
  if (q.error !== null) return <Missing back={back} text={t('books.collect.st.missing')} error={q.error} retry={q.refetch} />;
  const s = q.data;
  if (s === undefined) return <>{back}<p>{t('loading')}</p></>;
  const owed = s.toCollect;
  return (
    <>
      <h1>{t('books.collect.st.title', { party: s.party.name })}</h1>
      <p>{t('books.collect.st.days', { n: String(s.party.creditDays) })}</p>
      {payment.button === null ? null : <div className="kit-actions">{payment.button}</div>}
      {payment.dialog}
      <dl className="admin-facts" aria-label={t('books.collect.st.owed')}>
        <dt>{t('books.collect.st.owes')}</dt><dd>{formatMoney(owed.outstanding)}</dd>
        <dt>{t('books.collect.st.overdue')}</dt><dd>{formatMoney(owed.overdue)}</dd>
        <dt>{t('books.collect.st.oldest')}</dt><dd>{owed.oldestDue === null ? '' : formatDate(owed.oldestDue)}</dd>
        <dt>{t('books.collect.st.notOnBill')}</dt><dd>{formatMoney(owed.notOnABill)}</dd>
      </dl>
      <p className="kit-field-hint">{t('books.collect.st.notOnBill.note')}</p>

      <section aria-labelledby={billsId}>
        <h2 id={billsId}>{t('books.collect.bills')}</h2>
        {s.openBills.length === 0 ? <p>{t('books.collect.bills.none')}</p> : (
          <StackBox stack>
            <div className="kit-table-scroll" role="group" aria-labelledby={billsId} tabIndex={0}>
              <table>
                <thead>
                  <tr>
                    <th scope="col">{t('books.collect.bills.col.document')}</th>
                    <th scope="col">{t('books.collect.bills.col.date')}</th>
                    <th scope="col">{t('books.collect.bills.col.due')}</th>
                    <th scope="col" className="kit-numeric">{t('books.collect.bills.col.amount')}</th>
                    <th scope="col" className="kit-numeric">{t('books.collect.bills.col.paid')}</th>
                    <th scope="col" className="kit-numeric">{t('books.collect.bills.col.open')}</th>
                    <th scope="col">{t('books.collect.bills.col.overdue')}</th>
                  </tr>
                </thead>
                <tbody>
                  {s.openBills.map((b) => (
                    <tr key={`${b.table}:${b.id}`}>
                      <td data-label={t('books.collect.bills.col.document')}>{documentCell(b.table, b.id, b.documentNumber ?? b.entryNumber)}</td>
                      <td data-label={t('books.collect.bills.col.date')} className="kit-date">{formatDate(b.date)}</td>
                      <td data-label={t('books.collect.bills.col.due')} className="kit-date">{formatDate(b.due)}</td>
                      <td data-label={t('books.collect.bills.col.amount')} className="kit-numeric">{formatMoney(b.amount)}</td>
                      <td data-label={t('books.collect.bills.col.paid')} className="kit-numeric">{formatMoney(b.paid)}</td>
                      <td data-label={t('books.collect.bills.col.open')} className="kit-numeric">{formatMoney(b.open)}</td>
                      <td data-label={t('books.collect.bills.col.overdue')}>{b.overdue ? t('books.collect.yes') : t('books.collect.no')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </StackBox>
        )}
      </section>

      <section aria-labelledby={entriesId}>
        <h2 id={entriesId}>{t('books.collect.st.lines')}</h2>
        <Form aria-labelledby={entriesId} schema={range} filter defaultValues={applied} saved={false} onSubmit={async (r) => { setApplied(r); }}>
          <div className="admin-filters">
            <TextField name="from" label={t('books.collect.st.from')} type="date" />
            <TextField name="to" label={t('books.collect.st.to')} type="date" />
          </div>
          <SubmitButton>{t('books.collect.st.show')}</SubmitButton>
        </Form>
        <StackBox stack>
          <div className="kit-table-scroll" role="group" aria-labelledby={entriesId} tabIndex={0}>
            <table>
              <thead>
                <tr>
                  <th scope="col">{t('books.collect.st.col.date')}</th>
                  <th scope="col">{t('books.collect.st.col.entry')}</th>
                  <th scope="col">{t('books.collect.st.col.document')}</th>
                  <th scope="col">{t('books.collect.st.col.kind')}</th>
                  <th scope="col" className="kit-numeric">{t('books.collect.st.col.debit')}</th>
                  <th scope="col" className="kit-numeric">{t('books.collect.st.col.credit')}</th>
                  <th scope="col" className="kit-numeric">{t('books.collect.st.col.balance')}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td colSpan={6}>{t('books.collect.st.opening', { date: formatDate(applied.from) })}</td>
                  <td className="kit-numeric">{formatMoney(s.opening)}</td>
                </tr>
                {s.lines.map((l) => (
                  <tr key={`${l.sourceTable}:${l.sourceId}:${l.entryNumber}`}>
                    <td data-label={t('books.collect.st.col.date')} className="kit-date">{formatDate(l.businessDate)}</td>
                    <td data-label={t('books.collect.st.col.entry')}>{keepWhole(l.entryNumber)}</td>
                    <td data-label={t('books.collect.st.col.document')}>{documentCell(l.sourceTable, l.sourceId, l.documentNumber)}</td>
                    <td data-label={t('books.collect.st.col.kind')}>{kindText(l.kind)}</td>
                    <td data-label={t('books.collect.st.col.debit')} className="kit-numeric">{formatMoney(l.debit)}</td>
                    <td data-label={t('books.collect.st.col.credit')} className="kit-numeric">{formatMoney(l.credit)}</td>
                    <td data-label={t('books.collect.st.col.balance')} className="kit-numeric">{formatMoney(l.balance)}</td>
                  </tr>
                ))}
                <tr>
                  <td colSpan={6}>{t('books.collect.st.closing', { date: formatDate(applied.to) })}</td>
                  <td className="kit-numeric">{formatMoney(s.closing)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </StackBox>
        {s.lines.length === 0 ? <p>{t('books.collect.st.none')}</p> : null}
      </section>

      <Reminders id={partyId} party={s.party.name} />
    </>
  );
}
