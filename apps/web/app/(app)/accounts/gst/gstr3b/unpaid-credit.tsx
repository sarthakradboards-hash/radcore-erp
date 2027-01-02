'use client';
// Credit claimed on bills and expenses still unpaid 180 days on (RAD-169 on RAD-155's listUnpaidCredit; ADR-010 §10):
// the CA's monthly Rule 37 check, under gst:returns. As of today, since what is paid is what is paid by now. Every figure
// is the server's; nothing is reversed here.
import { formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import { getExpense } from '@radcore/lib-accounts/contract';
import { listUnpaidCredit } from '@radcore/lib-gst/contract';
import { getPurchaseBill } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { useId } from 'react';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { documentHref } from '../../collect/document-href.ts';
import { Loaded, ReportTable } from '../../reports/report-frame.tsx';
import { dated } from '../../../../../components/ui/dated.tsx';

const READ = { purchase_bills: getPurchaseBill.perm, expenses: getExpense.perm };

export function UnpaidCredit() {
  const { permissions } = useMe();
  const headingId = useId();
  const asAt = indiaDate(new Date());
  const q = useApiQuery(listUnpaidCredit, { asAt });
  const cols = [{ label: t('gst.unpaid.col.doc') }, { label: t('gst.unpaid.col.date') }, { label: t('gst.unpaid.col.supplier') }, { label: t('gst.unpaid.col.invoiceDate') },
    { label: t('gst.unpaid.col.days'), numeric: true }, { label: t('gst.unpaid.col.unpaid'), numeric: true },
    { label: t('gst.unpaid.col.credit'), numeric: true }];
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId}>{t('gst.unpaid.title')}</h2>
      <p>{dated(t('gst.unpaid.intro', { date: formatDate(asAt) }))}</p>
      <Loaded q={q}>{(r) => (r.items.length === 0 ? <p>{t('gst.unpaid.empty')}</p> : (
        <ReportTable caption={t('gst.unpaid.caption')} cols={cols}
          rows={r.items.map((x) => {
            const name = `${t(`gst.unpaid.doc.${x.documentTable}`)} ${x.number ?? t('books.unknown')}`;
            const mayOpen = permissions.some((p) => p === READ[x.documentTable]);
            const href = mayOpen ? documentHref(x.documentTable, x.documentId) : null;
            return { key: x.documentId, cells: [href === null ? name : <Link href={href}>{name}</Link>, formatDate(x.businessDate),
              x.partyName, formatDate(x.invoiceDate), String(x.days), formatMoney(x.unpaid), formatMoney(x.credit)] };
          })} />
      ))}</Loaded>
    </section>
  );
}
