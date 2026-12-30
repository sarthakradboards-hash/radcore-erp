'use client';
// One supplier's open bills (RAD-274), the one due first first, with Register payment. reports:read; paying needs what
// Register payment always does. A bill's amounts are costs, and its supplier's number is the server's to give.
import { getToPay } from '@radcore/lib-accounts/contract';
import { financialYear, formatDate, indiaDate } from '@radcore/lib-common';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useId } from 'react';
import { useCrumb } from '../../../../../components/shell/crumb.ts';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { PageHead } from '../../../../../components/ui/page/page-head.tsx';
import { CountCards, Missing } from '../../../../../components/ui/record/record.tsx';
import '../../../../../components/ui/table/table.css';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { showCost } from '../../../purchases/shared.tsx';
import { useSupplierPayment } from '../../../sales/invoices/register-payment.tsx';
import { documentHref } from '../../collect/document-href.ts';
import { owedCards } from '../owed-cards.ts';
import { Credits } from './credits.tsx';
import '../to-pay.css';

export default function SupplierToPayPage() {
  const { partyId } = useParams<{ partyId: string }>();
  const { permissions } = useMe();
  const q = useApiQuery(getToPay, { id: partyId });
  const payment = useSupplierPayment(q.data, q);
  useCrumb(q.data?.party.name);
  const billsId = useId();
  const back = <p><Link href="/accounts/to-pay">{t('books.toPay.back')}</Link></p>;
  if (q.data === undefined && q.error !== null) return <Missing back={back} text={t('books.toPay.missing')} error={q.error} retry={q.refetch} />;
  const s = q.data;
  if (s === undefined) return <p>{t('loading')}</p>;
  const today = indiaDate(new Date());
  return (
    <div className="to-pay">
      {payment.dialog}
      <PageHead title={s.party.name} intro={t('books.collect.st.days', { n: String(s.party.creditDays) })}
        actions={(
          <>
            {permissions.includes('parties:read')
              ? <Link className="kit-button" href={`/accounts/reports/party-ledger?partyId=${s.party.id}&from=${financialYear(today).start}&to=${today}`}>{t('books.toPay.ledger')}</Link> : null}
            {payment.button}
          </>
        )} />
      <CountCards label={t('books.toPay.totals')} cards={owedCards(s)} />
      <p className="kit-field-hint">{t('books.toPay.notOnBill.note')}</p>
      {s.bills.length === 0 ? <><h2 id={billsId}>{t('books.collect.bills')}</h2><p>{t('books.collect.bills.none')}</p></> : (
        <div className="kit-table">
          <h2 id={billsId}>{t('books.collect.bills')}</h2>
          <div className="kit-table-scroll" role="region" aria-labelledby={billsId} tabIndex={0}>
            <table className="to-pay-bills">
              <thead>
                <tr>
                  <th scope="col">{t('books.collect.bills.col.document')}</th>
                  <th scope="col">{t('books.collect.bills.col.date')}</th>
                  <th scope="col">{t('books.collect.bills.col.due')}</th>
                  <th scope="col" className="kit-numeric">{t('books.collect.bills.col.amount')}</th>
                  <th scope="col" className="kit-numeric">{t('books.collect.bills.col.paid')}</th>
                  <th scope="col" className="kit-numeric">{t('books.collect.bills.col.open')}</th>
                  <th scope="col">{t('books.toPay.col.details')}</th>
                </tr>
              </thead>
              <tbody>
                {s.bills.map((b) => {
                  // A link only where there is a number to read and a page to open.
                  const href = b.number === null ? null : documentHref(b.table, b.id);
                  const text = b.number ?? b.entryNumber;
                  const overdue = b.overdue ? <span className="kit-badge" data-tone="danger">{t('books.toPay.col.overdue')}</span> : null;
                  return (
                    <tr key={`${b.table}:${b.id}`}>
                      <td>{href === null ? text : <Link href={href}>{text}</Link>}</td>
                      <td data-wide className="kit-date">{formatDate(b.date)}</td>
                      <td data-wide className="kit-date">{formatDate(b.due)} {overdue}</td>
                      <td data-wide className="kit-numeric">{showCost(b.amount)}</td>
                      <td data-wide className="kit-numeric">{showCost(b.paid)}</td>
                      <td className="kit-numeric to-pay-figure">{showCost(b.open)}</td>
                      <td>
                        <span className="to-pay-line">
                          <span>{t('books.collect.bills.col.due')} {formatDate(b.due)}</span> · <span>{t('books.collect.bills.col.amount')} {showCost(b.amount)}</span>
                          {' · '}<span>{t('books.collect.bills.col.paid')} {showCost(b.paid)}</span> {overdue}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <Credits supplier={s} />
    </div>
  );
}
