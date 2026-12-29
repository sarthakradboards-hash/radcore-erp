'use client';
// One open document from Vyapar (RAD-170 on RAD-166's #765), under reports:read: an invoice's or bill's lines by GST rate.
import { getOpeningDocument } from '@radcore/lib-accounts/contract';
import { formatDate, stateName } from '@radcore/lib-common';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMe } from '../../../../../../../components/shell/session-provider.tsx';
import { Missing } from '../../../../../../../components/ui/record/record.tsx';
import '../../../../../../../components/ui/table/table.css';
import { useApiQuery } from '../../../../../../../lib/api/query.ts';
import { t } from '../../../../../../../lib/i18n/index.ts';
import '../../../../../admin/admin.css';
import { amountText, typeText, type OpeningDocument } from '../../document-values.ts';

export default function OpeningDocumentPage() {
  const { type, id } = useParams<{ type: OpeningDocument['type']; id: string }>();
  const mayRead = useMe().permissions.includes('reports:read');
  const q = useApiQuery(getOpeningDocument, { type, id }, { enabled: mayRead });
  const d = q.data;
  const back = <p><Link href="/accounts/vyapar/documents">{t('books.documents.back')}</Link></p>;
  if (!mayRead) return <p>{t('books.documents.noRead')}</p>;
  if (d === undefined) return q.error === null ? <p>{t('loading')}</p> : <Missing back={back} text={t('books.documents.missing')} retry={q.refetch} />;
  return (
    <>
      {back}
      <h1>{t('books.documents.heading', { type: typeText(d.type), number: d.number })}</h1>
      <dl className="admin-facts">
        <dt>{t('books.documents.col.party')}</dt><dd>{d.partyName}</dd>
        <dt>{t('books.documents.col.date')}</dt><dd>{formatDate(d.date)}</dd>
        {d.dueDate === null ? null : <><dt>{t('books.documents.col.due')}</dt><dd>{formatDate(d.dueDate)}</dd></>}
        {d.placeOfSupply === null ? null : <><dt>{t('books.documents.placeOfSupply')}</dt><dd>{stateName(d.placeOfSupply) ?? d.placeOfSupply}</dd></>}
        <dt>{t('books.documents.col.amount')}</dt><dd>{amountText(d.amount)}</dd>
        <dt>{t('books.documents.col.settled')}</dt><dd>{amountText(d.settled)}</dd>
        <dt>{t('books.documents.col.open')}</dt><dd>{amountText(d.open)}</dd>
      </dl>
      {d.lines.length === 0 ? null : (
        <div className="kit-table">
          <div className="kit-table-scroll" role="region" aria-label={t('books.documents.lines')} tabIndex={0}>
            <table>
              <caption>{t('books.documents.lines')}</caption>
              <thead>
                <tr>
                  <th scope="col" className="kit-numeric">{t('books.documents.col.rate')}</th>
                  <th scope="col" className="kit-numeric">{t('books.documents.col.taxable')}</th>
                  <th scope="col" className="kit-numeric">{t('books.documents.col.tax')}</th>
                </tr>
              </thead>
              <tbody>
                {d.lines.map((l) => (
                  <tr key={l.gstRate}>
                    <td className="kit-numeric">{`${l.gstRate}%`}</td>
                    <td className="kit-numeric">{amountText(l.taxable)}</td>
                    <td className="kit-numeric">{amountText(l.tax)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}
