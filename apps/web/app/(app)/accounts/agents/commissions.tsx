'use client';
// What each agent earned in a month (D-055), under agents:read: worked out as invoices post, with what came back taken off.
import { formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import { listCommissions } from '@radcore/lib-sales/contract';
import Link from 'next/link';
import { useId, useState } from 'react';
import { FailedNote } from '../../../../components/ui/page-state.tsx';
import { Table } from '../../../../components/ui/table/table.tsx';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { asWritten } from '../../admin/decimal.ts';

export function Commissions() {
  const id = useId();
  const [month, setMonth] = useState(() => indiaDate(new Date()).slice(0, 7));
  const list = useApiQuery(listCommissions, { month }, { enabled: month !== '' });
  return (
    <section aria-labelledby={`${id}h`}>
      <h2 id={`${id}h`}>{t('books.agents.earned.title')}</h2>
      <p>{t('books.agents.earned.due')}</p>
      <div className="kit-field">
        <label htmlFor={id}>{t('books.agents.earned.month')}</label>
        <input id={id} type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
      </div>
      {month === '' ? null : list.error !== null ? <FailedNote error={list.error} retry={() => { void list.refetch(); }} />
        : list.data === undefined ? <p>{t('loading')}</p>
        : list.data.items.length === 0 ? <p>{t('books.agents.earned.empty')}</p>
        : list.data.items.map((a) => (
          <Table key={a.partyId} stack caption={t('books.agents.earned.total', { name: a.name, total: formatMoney(a.total) })}
            rows={a.rows.map((r, i) => ({ ...r, key: `${r.invoiceId} ${i}` }))} rowKey={(r) => r.key} columns={[
              { header: t('books.agents.earned.col.invoice'), rowHeader: true, cell: (r) => <Link href={`/sales/invoices/${r.invoiceId}`}>{r.invoiceNumber}</Link> },
              { header: t('books.agents.earned.col.date'), cell: (r) => formatDate(r.date) },
              { header: t('books.agents.earned.col.note'), cell: (r) => r.creditNoteNumber ?? '' },
              { header: t('books.agents.earned.col.value'), cell: (r) => formatMoney(r.value) },
              { header: t('books.agents.col.earns'), cell: (r) => (r.basis === 'percent' ? t('books.agents.percent', { figure: asWritten(r.rate) })
                : t('books.agents.fixed', { figure: formatMoney(r.rate) })) },
              { header: t('books.agents.earned.col.amount'), cell: (r) => formatMoney(r.amount) },
            ]} />
        ))}
    </section>
  );
}
