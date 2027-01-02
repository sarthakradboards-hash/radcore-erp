'use client';
// What each agent earned in a month (D-055), under agents:read: worked out as invoices post, with what came back taken off.
import { formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import { listCommissions } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { Fragment, useId, useState } from 'react';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { useMonthHint, useReady } from '../../../../components/ui/form/month-hint.ts';
import '../../../../components/ui/form/form.css';
import { FailedNote } from '../../../../components/ui/page-state.tsx';
import { Table } from '../../../../components/ui/table/table.tsx';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { asWritten } from '../../admin/decimal.ts';
import { MakeBill } from './make-bill.tsx';

export function Commissions() {
  const id = useId();
  const mayBill = useMe().permissions.includes('bills:write');
  const [typed, setTyped] = useState(() => indiaDate(new Date()).slice(0, 7));
  // The last whole month stays listed while the box holds half of one, as Firefox and Safari send it (RAD-277).
  const [month, setMonth] = useState(typed);
  const whole = listCommissions.input.safeParse({ month: typed }).success;
  const hint = useMonthHint(t('hr.att.monthHint'));
  const ready = useReady();
  const list = useApiQuery(listCommissions, { month });
  return (
    <section aria-labelledby={`${id}h`}>
      <h2 id={`${id}h`}>{t('books.agents.earned.title')}</h2>
      <p>{t('books.agents.earned.due')}</p>
      <div className="kit-field">
        <label htmlFor={id}>{t('books.agents.earned.month')}</label>
        <input id={id} type="month" disabled={!ready} value={typed} placeholder={t('hr.att.monthHint')} aria-invalid={!whole}
          aria-describedby={[whole ? '' : `${id}e`, hint === undefined ? '' : `${id}n`].join(' ').trim() || undefined}
          onChange={(e) => { const v = e.target.value; setTyped(v); if (listCommissions.input.safeParse({ month: v }).success) setMonth(v); }} />
        {hint === undefined ? null : <p id={`${id}n`}>{hint}</p>}
        {whole ? null : <p id={`${id}e`} role="status" className="kit-field-error">{t(typed === '' ? 'kit.form.partialMonth' : 'kit.form.wrongMonth')}</p>}
      </div>
      {list.error !== null ? <FailedNote error={list.error} retry={() => { void list.refetch(); }} />
        : list.data === undefined ? <p>{t('loading')}</p>
        : list.data.items.length === 0 ? <p>{t('books.agents.earned.empty')}</p>
        : list.data.items.map((a) => (
          <Fragment key={a.partyId}><Table stack caption={t('books.agents.earned.total', { name: a.name, total: formatMoney(a.total), due: formatMoney(a.due) })}
            rows={a.rows.map((r, i) => ({ ...r, key: `${r.invoiceId} ${i}` }))} rowKey={(r) => r.key} columns={[
              { header: t('books.agents.earned.col.invoice'), rowHeader: true, cell: (r) => (r.invoiceNumber === '' ? '—' : <Link href={`/sales/invoices/${r.invoiceId}`}>{r.invoiceNumber}</Link>) },
              { header: t('books.agents.earned.col.date'), cell: (r) => formatDate(r.date) },
              { header: t('books.agents.earned.col.note'), cell: (r) => (r.creditNoteNumber === '' ? '—' : r.creditNoteNumber ?? '') },
              { header: t('books.agents.earned.col.value'), numeric: true, cell: (r) => formatMoney(r.value) },
              { header: t('books.agents.col.earns'), cell: (r) => (r.basis === 'percent' ? t('books.agents.percent', { figure: asWritten(r.rate) })
                : t('books.agents.fixed', { figure: formatMoney(r.rate) })) },
              { header: t('books.agents.earned.col.amount'), numeric: true, cell: (r) => formatMoney(r.amount) },
              { header: t('books.agents.earned.col.paid'), cell: (r) => (r.customerPaid === null ? '—' : t(r.customerPaid ? 'books.agents.earned.paid' : 'books.agents.earned.unpaid')) },
            ]} />
          {mayBill ? <MakeBill partyId={a.partyId} name={a.name} month={month} /> : null}</Fragment>
        ))}
    </section>
  );
}
