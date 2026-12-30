'use client';
// One open document from Vyapar (RAD-170 on RAD-166's #765), under reports:read: an invoice's or bill's lines by GST rate.
import { HomeLink, PageState } from '../../../../../../../components/ui/page-state.tsx';
import { getOpeningDocument } from '@radcore/lib-accounts/contract';
import { formatDate, formatMoney, stateName } from '@radcore/lib-common';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMe } from '../../../../../../../components/shell/session-provider.tsx';
import { Missing } from '../../../../../../../components/ui/record/record.tsx';
import '../../../../../../../components/ui/table/table.css';
import { useApiQuery } from '../../../../../../../lib/api/query.ts';
import { t } from '../../../../../../../lib/i18n/index.ts';
import '../../../../../admin/admin.css';
import { openingLeft } from '../../../../../sales/credit-notes/credit-values.ts';
import { amountText, typeText, type OpeningDocument } from '../../document-values.ts';

export default function OpeningDocumentPage() {
  const { type, id } = useParams<{ type: OpeningDocument['type']; id: string }>();
  const { permissions } = useMe();
  const mayRead = permissions.includes('reports:read');
  const q = useApiQuery(getOpeningDocument, { type, id }, { enabled: mayRead });
  const d = q.data;
  const back = <p><Link href="/accounts/vyapar/documents">{t('books.documents.back')}</Link></p>;
  if (!mayRead) return <PageState title={t('state.noAccess')} action={<HomeLink />}><p>{t('books.documents.noRead')}</p></PageState>;
  if (d === undefined) return q.error === null ? <p>{t('loading')}</p> : <Missing back={back} text={t('books.documents.missing')} error={q.error} retry={q.refetch} />;
  return (
    <>
      <h1>{t('books.documents.heading', { type: typeText(d.type), number: d.number })}</h1>
      {d.type !== 'invoice' ? null : (
        <p className="kit-actions">
          {permissions.includes('credit_notes:write') && openingLeft(d).length > 0
            ? <Link className="kit-button" href={`/sales/credit-notes/new?openingInvoiceId=${d.id}`}>{t('books.documents.creditNote')}</Link> : null}
          {permissions.includes('sales:read') ? <Link href={`/sales/credit-notes?openingInvoiceId=${d.id}`}>{t('books.documents.creditNotes')}</Link> : null}
        </p>
      )}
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
        <div className="kit-table kit-table-stack">
          <div className="kit-table-scroll" role="region" aria-label={t('books.documents.lines')} tabIndex={0}>
            <table>
              <caption>{t('books.documents.lines')}</caption>
              <thead>
                <tr>
                  <th scope="col" className="kit-numeric">{t('books.documents.col.rate')}</th>
                  <th scope="col" className="kit-numeric">{t('books.documents.col.taxable')}</th>
                  <th scope="col" className="kit-numeric">{t('books.documents.col.tax')}</th>
                  {d.type !== 'invoice' ? null : <th scope="col" className="kit-numeric">{t('books.documents.col.left')}</th>}
                </tr>
              </thead>
              <tbody>
                {d.lines.map((l) => (
                  <tr key={l.id}>
                    <td data-label={t('books.documents.col.rate')} className="kit-numeric">{`${l.gstRate}%`}</td>
                    <td data-label={t('books.documents.col.taxable')} className="kit-numeric">{amountText(l.taxable)}</td>
                    <td data-label={t('books.documents.col.tax')} className="kit-numeric">{amountText(l.tax)}</td>
                    {l.left === null ? null : <td data-label={t('books.documents.col.left')} className="kit-numeric">{t('books.documents.left', { taxable: formatMoney(l.left.taxable), tax: formatMoney(l.left.tax) })}</td>}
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
