'use client';
// A month's bank list (RAD-218, ADR-014 §9): pay:read's. Each account is shown whole, which the server logs as a look; the file
// is made here from what the server sent. Anyone left out for want of an account is named.
import { isMasked } from '@radcore/lib-common';
import { bankList } from '@radcore/lib-payroll/contract';
import { formatMoney } from '@radcore/lib-common';
import { DataTable, type Column } from '../../../../components/ui/table/data-table.tsx';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { wholeList } from '../../admin/workshop/shared.ts';
import type { z } from 'zod';
import { failure } from '../shared.ts';
import { monthText } from '../../../../lib/month.ts';

type Row = z.output<typeof bankList.output>['items'][number];
const text = (v: unknown) => (typeof v === 'string' && !isMasked(v) ? v : '');
// A cell is quoted, and a leading = + - @ is made text, so a spreadsheet never runs a name as a formula.
const cell = (v: string) => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replaceAll('"', '""')}"`;

export function BankList({ id }: { id: string }) {
  const q = useApiQuery(bankList, { id });
  if (q.error !== null) return <p role="alert" className="kit-form-alert">{failure(q.error)}</p>;
  const d = q.data;
  const columns: Column<Row>[] = [
    { id: 'who', header: t('hr.bank.col.who'), cell: (r) => `${r.name} (${r.code})` },
    { id: 'holder', header: t('hr.bank.col.holder'), cell: (r) => text(r.holder) },
    { id: 'acct', header: t('hr.bank.col.account'), cell: (r) => text(r.accountNumber) },
    { id: 'ifsc', header: t('hr.bank.col.ifsc'), cell: (r) => text(r.ifsc) },
    { id: 'net', header: t('hr.bank.col.net'), cell: (r) => formatMoney(text(r.net)) },
    { id: 'paid', header: t('hr.bank.col.paid'), cell: (r) => t(r.paid ? 'hr.bank.paid' : 'hr.bank.unpaid') },
  ];
  // A masked figure would be a blank cell in the file: without the right to see them there is nothing to send to the bank.
  const hidden = d?.items.some((r) => [r.holder, r.accountNumber, r.ifsc, r.net].some((v) => isMasked(v))) === true;
  const download = () => {
    if (d === undefined || hidden) return;
    const csv = ['Name,Account holder,Account number,IFSC,Net pay,Paid', ...d.items.map((r) => [r.name, text(r.holder), text(r.accountNumber), text(r.ifsc), text(r.net), r.paid ? 'yes' : 'no'].map(cell).join(','))].join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `bank-list-${d.month}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };
  return (
    <section aria-labelledby="bank-title">
      <h2 id="bank-title">{t('hr.bank.title', { month: monthText(d?.month ?? '') })}</h2>
      <DataTable caption={t('hr.bank.title', { month: monthText(d?.month ?? '') })} columns={columns} rowKey={(r) => r.id} empty={t('hr.bank.none')} list={wholeList(q, (x) => x.items)} />
      {d === undefined ? null : (
        <>
          <p>{t('hr.bank.total', { total: formatMoney(d.total) })}</p>
          {d.skipped.length === 0 ? null : <p role="status">{t('hr.bank.skipped', { who: d.skipped.map((s) => `${s.name} (${s.code})`).join(', ') })}</p>}
          {hidden ? <p role="alert" className="kit-form-alert">{t('hr.bank.hidden')}</p> : null}
          <button type="button" className="kit-button" aria-disabled={hidden} onClick={download}>{t('hr.bank.download')}</button>
        </>
      )}
    </section>
  );
}
