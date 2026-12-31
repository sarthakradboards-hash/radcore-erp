'use client';
// Payslips in My work (RAD-218, ADR-014 §9): the person's own paid months, each printable and shareable as a fresh link whose
// address is shown this once. Nothing shows for a person with no employee record.
import { formatMoney } from '@radcore/lib-common';
import { myPayslips, printPayslip, sharePayslip } from '@radcore/lib-payroll/contract';
import { useState } from 'react';
import type { z } from 'zod';
import { later } from '../../../components/ui/live-region.tsx';
import { DataTable, type Column } from '../../../components/ui/table/data-table.tsx';
import { useApiMutation, useApiQuery } from '../../../lib/api/query.ts';
import { t } from '../../../lib/i18n/index.ts';
import { wholeList } from '../admin/workshop/shared.ts';
import { PrintButtons } from '../sales/print-buttons.tsx';
import { failure } from './shared.ts';
import { monthText } from '../../../lib/month.ts';

type Row = z.output<typeof myPayslips.output>['items'][number];

export function PayslipsCard() {
  const q = useApiQuery(myPayslips, {});
  const share = useApiMutation(sharePayslip, {});
  const [made, setMade] = useState<{ id: string; address: string } | null>(null);
  const [problem, setProblem] = useState('');
  if (q.data?.linked !== true) return null;
  const columns: Column<Row>[] = [
    { id: 'month', header: t('hr.slip.col.month'), cell: (r) => monthText(r.month) },
    { id: 'net', header: t('hr.slip.col.net'), cell: (r) => formatMoney(r.net) },
    { id: 'act', header: '', cell: (r) => (
      <>
        <PrintButtons contract={printPayslip} id={r.id} papers={['a4']} label={t('hr.slip.print', { month: monthText(r.month) })} />{' '}
        <button type="button" className="kit-button" aria-label={t('hr.slip.linkFor', { month: monthText(r.month) })} aria-disabled={share.isPending}
          onClick={() => {
            if (share.isPending) return;
            setProblem('');
            share.submit({ id: r.id }).then((l) => { setMade({ id: r.id, address: `${window.location.origin}${l.path}` }); later(t('hr.slip.made')); },
              (e: unknown) => setProblem(failure(e)));
          }}>{t('hr.slip.link')}</button>
        {made?.id === r.id ? (
          <p><label>{t('hr.slip.address')}{' '}<input type="text" readOnly value={made.address} onFocus={(e) => e.currentTarget.select()} /></label>
            <span className="kit-field-hint"> {t('hr.slip.once')}</span></p>
        ) : null}
      </>
    ) },
  ];
  return (
    <section aria-labelledby="payslips-title">
      <h2 id="payslips-title">{t('hr.slip.title')}</h2>
      {problem === '' ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
      <DataTable caption={t('hr.slip.title')} columns={columns} rowKey={(r) => r.id} empty={t('hr.slip.none')} list={wholeList(q, (d) => d.items)} />
    </section>
  );
}
