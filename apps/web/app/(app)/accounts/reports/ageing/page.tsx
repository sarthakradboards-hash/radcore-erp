'use client';
// Receivables and payables ageing (RAD-169 on RAD-160's ageing; ADR-009 §13), under reports:read: each party's open bills
// by days past due, a page of parties at a time, and the whole side's totals. Every figure is the server's.
import { formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import { ageingContract } from '@radcore/lib-accounts/contract';
import { Fragment, useState } from 'react';
import type { z } from 'zod';
import { DataTable, type Column } from '../../../../../components/ui/table/data-table.tsx';
import { ApiError } from '../../../../../lib/api-client.ts';
import { useApiList } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ChoiceButtons } from '../../../admin/shared.tsx';
import { DatesForm, ReportPage, useAskedDates } from '../report-frame.tsx';
import { askedOn, BUCKETS } from './ageing-values.ts';

type Ageing = z.output<typeof ageingContract.output>;
type Row = Ageing['items'][number];
type Side = 'receivable' | 'payable';

function AgeingReport() {
  const today = indiaDate(new Date());
  const schema = askedOn(today);
  const dates = useAskedDates(schema, { on: today });
  const [side, setSide] = useState<Side>('receivable');
  const list = useApiList(ageingContract, { filter: { side, on: dates.on } });
  // Every page carries the same day and totals.
  const whole = list.pages[0] as Ageing | undefined;
  const columns: Column<Row>[] = [
    { id: 'party', header: t('reports.ageing.col.party'), cell: (r) => r.name },
    ...BUCKETS.map((b): Column<Row> => ({ id: b, header: t(`reports.ageing.col.${b}`), numeric: true, cell: (r) => formatMoney(r[b]) })),
  ];
  const caption = t(`reports.ageing.caption.${side}`, { date: formatDate(dates.on) });
  return (
    <>
      <ChoiceButtons<Side> label={t('reports.ageing.side')} value={side} onChange={setSide}
        options={[{ value: 'receivable', label: t('reports.ageing.receivable') }, { value: 'payable', label: t('reports.ageing.payable') }]} />
      <DatesForm schema={schema} values={dates} fields={[{ name: 'on', label: t('reports.ageing.on') }]} />
      {/* The form refuses an earlier day; the server does too when the page was left open past midnight. */}
      {list.error instanceof ApiError && list.error.code === 'ageing_in_past'
        ? <p role="alert" className="kit-form-alert">{t('reports.ageing.err.past')}</p> : null}
      {whole === undefined ? null : (
        <dl className="admin-facts" aria-label={t(`reports.ageing.totals.${side}`)}>
          {BUCKETS.map((b) => (
            // The list is a two-column grid, so each term and figure sit in it directly.
            <Fragment key={b}><dt>{t(`reports.ageing.col.${b}`)}</dt><dd>{formatMoney(whole.totals[b])}</dd></Fragment>
          ))}
        </dl>
      )}
      <DataTable caption={caption} columns={columns} rowKey={(r) => r.partyId} list={list} empty={t(`reports.ageing.empty.${side}`)} />
    </>
  );
}

export default function AgeingPage() {
  return <ReportPage title={t('reports.ageing.title')} intro={t('reports.ageing.intro')}><AgeingReport /></ReportPage>;
}
