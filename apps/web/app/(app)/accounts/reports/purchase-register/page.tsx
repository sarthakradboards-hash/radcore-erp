'use client';
// The purchase register over two dates (D-108; ADR-009 §13), under reports:read: posted bills, supplier notes as minus
// rows, cancellations reversed on their date, and the totals. Every amount is a cost, masked without cost:read, and the server's.
import { dateString, formatDate, indiaDate } from '@radcore/lib-common';
import { purchaseRegisterContract, purchaseRegisterExport } from '@radcore/lib-purchasing/contract';
import Link from 'next/link';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { Value } from '../../../stock/shared.tsx';
import { ExportButton } from '../export-button.tsx';
import { DatesForm, Loaded, ReportPage, ReportTable, useAskedDates } from '../report-frame.tsx';

const asked = z.object({ from: dateString(), to: dateString() })
  .refine((r) => r.from <= r.to, { error: t('reports.err.range'), path: ['to'] });

type Register = z.output<typeof purchaseRegisterContract.output>;
const AMOUNTS = ['taxable', 'cgst', 'sgst', 'igst', 'roundOff', 'total', 'tds'] as const;
const amountCells = (x: Register['totals']) => AMOUNTS.map((k) => <Value key={k} x={x[k]} />);
const PATHS = { bill: '/purchases/bills', debit_note: '/purchases/returns', credit_note: null } as const;

function PurchaseRegister() {
  const today = indiaDate(new Date());
  const dates = useAskedDates(asked, { from: `${today.slice(0, 7)}-01`, to: today });
  const q = useApiQuery(purchaseRegisterContract, dates);
  const mayOpen = useMe().permissions.includes('purchasing:read');
  const cols = [{ label: t('reports.register.number') }, { label: t('reports.kind') }, { label: t('reports.date') }, { label: t('reports.register.supplier') },
    { label: t('reports.register.gstin') }, { label: t('reports.register.theirNumber') }, { label: t('reports.register.theirDate') },
    ...AMOUNTS.map((k) => ({ label: t(`reports.register.${k}`), numeric: true }))];
  const number = (x: Register['rows'][number]) => {
    const path = PATHS[x.kind];
    const text = x.number ?? t(`reports.register.${x.kind}`);
    return mayOpen && path !== null ? <Link href={`${path}/${x.id}`}>{text}</Link> : text;
  };
  return (
    <>
      <DatesForm schema={asked} values={dates} fields={[{ name: 'from', label: t('reports.from') }, { name: 'to', label: t('reports.to') }]} />
      <Loaded q={q}>{(r) => (
        <>
          <ExportButton contract={purchaseRegisterExport} filter={dates} />
          <ReportTable caption={t('reports.register.title')} cols={cols}
            rows={r.rows.map((x) => ({ key: `${x.kind}:${x.id}:${x.reversed}`, cells: [number(x),
              x.reversed ? `${t(`reports.register.${x.kind}`)}, ${t('reports.register.reversed')}` : t(`reports.register.${x.kind}`), formatDate(x.date), x.supplierName, x.supplierGstin ?? '',
              x.supplierNumber ?? '', x.supplierDate === null ? '' : formatDate(x.supplierDate), ...amountCells(x)] }))}
            foot={[t('reports.total'), '', '', '', '', '', '', ...amountCells(r.totals)]} />
        </>
      )}</Loaded>
    </>
  );
}

export default function PurchaseRegisterPage() {
  return <ReportPage title={t('reports.register.title')} intro={t('reports.register.intro')}><PurchaseRegister /></ReportPage>;
}
