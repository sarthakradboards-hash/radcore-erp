'use client';
// Receivables and payables ageing (RAD-169 on RAD-160's ageing; ADR-009 §13), under reports:read: each party's open bills
// by days past due, a page of parties at a time, and the whole side's totals. Every figure is the server's.
import { financialYear, formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import { ageingContract, ageingExport } from '@radcore/lib-accounts/contract';
import Link from 'next/link';
import { Fragment, useId, useState } from 'react';
import type { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { DataTable, type Column } from '../../../../../components/ui/table/data-table.tsx';
import { ApiError } from '../../../../../lib/api-client.ts';
import { useApiList } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ChoiceButtons } from '../../../admin/shared.tsx';
import { useKeepInUrl, useShowFromUrl } from '../../../show-from-url.ts';
import { ExportButton } from '../export-button.tsx';
import { DatesForm, ReportPage, useAskedDates } from '../report-frame.tsx';
import { askedOn, BUCKETS } from './ageing-values.ts';

type Ageing = z.output<typeof ageingContract.output>;
type Row = Ageing['items'][number];
type Side = 'receivable' | 'payable';

function AgeingReport() {
  const today = indiaDate(new Date());
  const schema = askedOn(today);
  const dates = useAskedDates(schema, { on: today });
  const asked = useShowFromUrl<Side>(['receivable', 'payable'], 'side');
  const [side, setSide] = useState<Side>(asked === 'all' ? 'receivable' : asked);
  useKeepInUrl({ side: side === 'receivable' ? undefined : side, on: dates.on === today ? undefined : dates.on });
  const totalsId = useId();
  // The party ledger picks its party from the list, which needs parties:read.
  const mayLedger = useMe().permissions.includes('parties:read');
  const list = useApiList(ageingContract, { filter: { side, on: dates.on } });
  // Every page carries the same day and totals.
  const whole = list.pages[0] as Ageing | undefined;
  const columns: Column<Row>[] = [
    { id: 'party', header: t('reports.ageing.col.party'), cell: (r) => (!mayLedger ? r.name : (
      // This financial year's lines up to today, since each bill's open amount is today's.
      <Link href={`/accounts/reports/party-ledger?partyId=${r.partyId}&from=${financialYear(today).start}&to=${today}`}>{r.name}</Link>
    )) },
    ...BUCKETS.map((b): Column<Row> => ({ id: b, header: t(`reports.ageing.col.${b}`), numeric: true, total: (r) => r[b], cell: (r) => formatMoney(r[b]) })),
  ];
  // The form refuses an earlier day; the server does too when the page was left open past midnight. Then its words are
  // all there is to show: the table would add a second, vaguer alert.
  const past = list.error instanceof ApiError && list.error.code === 'ageing_in_past';
  return (
    <>
      <ChoiceButtons<Side> label={t('reports.ageing.side')} value={side} onChange={setSide}
        options={[{ value: 'receivable', label: t('reports.ageing.receivable') }, { value: 'payable', label: t('reports.ageing.payable') }]} />
      <DatesForm schema={schema} values={dates} fields={[{ name: 'on', label: t('reports.ageing.on') }]} />
      {past ? <p role="alert" className="kit-form-alert">{t('reports.ageing.err.past')}</p> : (
        <>
          {whole === undefined ? null : <ExportButton contract={ageingExport} filter={{ side, on: dates.on }} />}
          {whole === undefined ? null : (
            <section aria-labelledby={totalsId}>
              {/* The day is here, not in the table's caption, which a narrow screen cuts off. */}
              <h2 id={totalsId}>{t(`reports.ageing.totals.${side}`, { date: formatDate(whole.on) })}</h2>
              <dl className="admin-facts">
                {BUCKETS.map((b) => (
                  // The list is a two-column grid, so each term and figure sit in it directly.
                  <Fragment key={b}><dt>{t(`reports.ageing.col.${b}`)}</dt><dd>{formatMoney(whole.totals[b])}</dd></Fragment>
                ))}
              </dl>
            </section>
          )}
          <DataTable caption={t(`reports.ageing.caption.${side}`)} columns={columns} rowKey={(r) => r.partyId} list={list}
            empty={t(`reports.ageing.empty.${side}`)} />
        </>
      )}
    </>
  );
}

export default function AgeingPage() {
  return <ReportPage title={t('reports.ageing.title')} intro={t('reports.ageing.intro')}><AgeingReport /></ReportPage>;
}
