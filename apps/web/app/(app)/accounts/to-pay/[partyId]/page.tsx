'use client';
// One supplier's open bills (RAD-274), the one due first first, with Register payment. reports:read; paying needs what
// Register payment always does. A bill's amounts are costs, and its supplier's number is the server's to give.
import { getToPay } from '@radcore/lib-accounts/contract';
import { financialYear, formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useId } from 'react';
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

export default function SupplierToPayPage() {
  const { partyId } = useParams<{ partyId: string }>();
  const { permissions } = useMe();
  const q = useApiQuery(getToPay, { id: partyId });
  const payment = useSupplierPayment(q.data, q);
  const billsId = useId();
  const back = <p><Link href="/accounts/to-pay">{t('books.toPay.back')}</Link></p>;
  if (q.data === undefined && q.error !== null) return <Missing back={back} text={t('books.toPay.missing')} retry={q.refetch} />;
  const s = q.data;
  if (s === undefined) return <p>{t('loading')}</p>;
  const today = indiaDate(new Date());
  return (
    <>
      {payment.dialog}
      <PageHead title={t('books.toPay.supplier', { party: s.party.name })} intro={t('books.collect.st.days', { n: String(s.party.creditDays) })}
        actions={(
          <>
            {permissions.includes('parties:read')
              ? <Link className="kit-button" href={`/accounts/reports/party-ledger?partyId=${s.party.id}&from=${financialYear(today).start}&to=${today}`}>{t('books.toPay.ledger')}</Link> : null}
            {payment.button}
          </>
        )} />
      <CountCards label={t('books.toPay.totals')} cards={owedCards(s)} />
      <h2 id={billsId}>{t('books.collect.bills')}</h2>
      {s.bills.length === 0 ? <p>{t('books.collect.bills.none')}</p> : (
        <div className="kit-table">
          <div className="kit-table-scroll" role="region" aria-labelledby={billsId} tabIndex={0}>
            <table>
              <thead>
                <tr>
                  <th scope="col">{t('books.collect.bills.col.document')}</th>
                  <th scope="col">{t('books.collect.bills.col.date')}</th>
                  <th scope="col">{t('books.collect.bills.col.due')}</th>
                  <th scope="col" className="kit-numeric">{t('books.collect.bills.col.open')}</th>
                  <th scope="col" className="kit-numeric">{t('books.collect.bills.col.amount')}</th>
                  <th scope="col" className="kit-numeric">{t('books.collect.bills.col.paid')}</th>
                  <th scope="col">{t('books.collect.bills.col.overdue')}</th>
                </tr>
              </thead>
              <tbody>
                {s.bills.map((b) => {
                  // A link only where there is a number to read and a page to open.
                  const href = b.number === null ? null : documentHref(b.table, b.id);
                  const text = b.number ?? b.entryNumber;
                  return (
                    <tr key={`${b.table}:${b.id}`}>
                      <td>{href === null ? text : <Link href={href}>{text}</Link>}</td>
                      <td>{formatDate(b.date)}</td>
                      <td>{formatDate(b.due)}</td>
                      <td className="kit-numeric">{showCost(b.open)}</td>
                      <td className="kit-numeric">{showCost(b.amount)}</td>
                      <td className="kit-numeric">{showCost(b.paid)}</td>
                      <td>{b.overdue ? t('books.collect.yes') : t('books.collect.no')}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <p className="kit-field-hint">{t('books.toPay.notOnBill.note')}</p>
    </>
  );
}
