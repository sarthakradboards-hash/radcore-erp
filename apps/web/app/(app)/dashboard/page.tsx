'use client';
// The owner summary (RAD-211): sales, collections, receivables, payables, stock value, cash and bank and service, each from
// the report it matches and shown only to a role that holds that report's key. Income, collections and service revenue are
// for the chosen period; receivables, payables and open jobs are as at today (the ageing can't look back); stock and
// cash are as at the period's last day. Every note says which.
import { ageingContract, balanceSheetContract, getReceiptTotals, listMoneyAccounts, listToPay, profitAndLossContract } from '@radcore/lib-accounts/contract';
import { getLeadCounts } from '@radcore/lib-crm/contract';
import { getSalesDashboard } from '@radcore/lib-sales/contract';
import { getJobDashboard, getJobRevenue } from '@radcore/lib-service/contract';
import { stockValuationContract } from '@radcore/lib-stock/contract';
import { addDays, dec, financialYear, formatDate, formatMoney, indiaDate, isMasked, period, sum, type Masked } from '@radcore/lib-common';
import { useState } from 'react';
import { useMe } from '../../../components/shell/session-provider.tsx';
import { Pii } from '../../../components/ui/masked.tsx';
import { useApiQuery } from '../../../lib/api/query.ts';
import { t } from '../../../lib/i18n/index.ts';
import { Bars, ChartCard } from './charts.tsx';
import { Card, Failed, monthsIn, Note, Opens, Parts, Tabs } from './parts.tsx';
import './dashboard.css';

const PERIODS = ['month', 'last', 'fy'] as const;
type Which = (typeof PERIODS)[number];
type Range = { from: string; to: string };

/** The period's dates, India time, never past today; the financial year runs April to March. */
function rangeOf(which: Which, today: string): Range {
  if (which === 'month') return { from: period(today).start, to: today };
  if (which === 'last') { const m = period(addDays(period(today).start, -1)); return { from: m.start, to: m.end }; }
  return { from: financialYear(today).start, to: today };
}

const MONTH = new Intl.DateTimeFormat('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' });
const monthOf = (ym: string) => MONTH.format(new Date(`${ym}-01T00:00:00Z`));
const forPeriod = (r: Range) => t('dash.forPeriod', { from: formatDate(r.from), to: formatDate(r.to) });

function Figure({ tint, label, note, q, value, href }: { tint: 0 | 1 | 2 | 3 | 4; label: string; note: string; href?: string;
  q: { error: unknown; data: unknown }; value: () => string | Masked }) {
  return (
    <Card tint={tint} label={label}>
      {q.error !== null ? <Failed /> : q.data === undefined ? null : <p className="dash-kpi-value"><Opens href={href}><Pii value={value()} /></Opens></p>}
      <Note>{note}</Note>
    </Card>
  );
}

function Tiles({ r }: { r: Range }) {
  const { permissions } = useMe();
  const has = (k: string) => permissions.includes(k);
  const reports = has('reports:read');
  const today = indiaDate(new Date());
  const pl = useApiQuery(profitAndLossContract, r, { enabled: reports });
  const receipts = useApiQuery(getReceiptTotals, { dates: r }, { enabled: has('payments:read') });
  const owe = (side: 'receivable' | 'payable') => ({ limit: 1, filter: { side } });
  const receivable = useApiQuery(ageingContract, owe('receivable'), { enabled: reports });
  const payable = useApiQuery(listToPay, { filter: {}, limit: 1 }, { enabled: reports });
  const stock = useApiQuery(stockValuationContract, { limit: 1, filter: { asAt: r.to } }, { enabled: reports && has('cost:read') });
  const sheet = useApiQuery(balanceSheetContract, { asAt: r.to }, { enabled: reports && has('money_accounts:read') });
  const accounts = useApiQuery(listMoneyAccounts, {}, { enabled: reports && has('money_accounts:read') });
  const jobs = useApiQuery(getJobDashboard, {}, { enabled: has('jobs:read') });
  const revenue = useApiQuery(getJobRevenue, r, { enabled: has('jobs:reports') });
  const ids = new Set(accounts.data?.items.map((a) => a.id));
  const asAt = (d: string) => t('dash.asAt', { date: formatDate(d) });
  const dates = `from=${r.from}&to=${r.to}`;
  return (
    <>
      {reports ? <Figure tint={0} label={t('dash.income')} href={`/accounts/reports/profit-and-loss?${dates}`} note={`${t('dash.beforeGst')} ${forPeriod(r)}`} q={pl} value={() => formatMoney(pl.data!.totals.income)} /> : null}
      {has('payments:read') ? <Figure tint={1} label={t('dash.collections')} href={`/accounts/payments?kind=receipt&status=posted&${dates}`} note={`${t('dash.beforeRefunds')} ${forPeriod(r)}`} q={receipts} value={() => formatMoney(receipts.data!.total)} /> : null}
      {reports ? <>
        <Figure tint={2} label={t('dash.toCollect')} href="/accounts/reports/ageing?side=receivable" note={asAt(today)} q={receivable} value={() => formatMoney(receivable.data!.totals.balance)} />
        <Figure tint={3} label={t('dash.toPay')} href="/accounts/to-pay" note={payable.data && !dec(payable.data.totals.advances).isZero() ? `${asAt(today)} · ${t('books.toPay.advances')} ${formatMoney(payable.data.totals.advances)}` : asAt(today)}
          q={payable} value={() => formatMoney(payable.data!.totals.outstanding)} />
      </> : null}
      {reports && has('cost:read') ? <Figure tint={4} label={t('dash.stockValue')} href={`/accounts/reports/stock-valuation?asAt=${r.to}`} note={asAt(r.to)} q={stock}
        value={() => { const v = stock.data!.totals.value; return isMasked(v) ? v : formatMoney(v); }} /> : null}
      {reports && has('money_accounts:read') ? <Figure tint={0} label={t('dash.cashBank')} note={asAt(r.to)} q={{ error: sheet.error ?? accounts.error, data: sheet.data && accounts.data }}
        value={() => formatMoney(sum(sheet.data!.assets.filter((a) => ids.has(a.accountId)).map((a) => a.amount)))} /> : null}
      {has('jobs:read') ? <Figure tint={1} label={t('dash.openJobs')} href="/workshop/jobs" note={asAt(today)} q={jobs} value={() => String(jobs.data!.tiles.open)} /> : null}
      {has('jobs:reports') ? <Figure tint={2} label={t('dash.serviceRevenue')} note={`${t('dash.beforeGst')} ${forPeriod(r)}`} q={revenue} value={() => formatMoney(revenue.data!.total)} /> : null}
    </>
  );
}

/** Today's sales and new leads (D-044): as at today whatever the period, each at the person's own record scope. */
function Today() {
  const { permissions } = useMe();
  const today = indiaDate(new Date());
  const sales = useApiQuery(getSalesDashboard, { dates: { from: today, to: today } }, { enabled: permissions.includes('sales:dashboard') });
  const leads = useApiQuery(getLeadCounts, {}, { enabled: permissions.includes('leads:read') });
  const note = `${t('dash.asAt', { date: formatDate(today) })}`;
  return (
    <>
      {permissions.includes('sales:dashboard') ? <Card tint={3} label={t('dash.soldToday')}>
        {sales.error !== null ? <Failed /> : sales.data === undefined ? null : <>
          <p className="dash-kpi-value">{formatMoney(dec(sales.data.total).minus(sales.data.credited).toFixed(2))}</p>
          {/* The figure is net of credit notes, so the invoices' list opens from the invoiced amount (as on Sales). */}
          <Parts of={sales.data} href={`/sales/invoices?status=posted&from=${today}&to=${today}`} />
        </>}
        <Note>{`${t('dash.withGst')} · ${note}`}</Note>
      </Card> : null}
      {permissions.includes('leads:read') ? <Figure tint={4} label={t('dash.newLeads')} href="/crm/leads" note={note} q={leads} value={() => String(leads.data!.newToday)} /> : null}
    </>
  );
}

function Collections({ r }: { r: Range }) {
  const q = useApiQuery(getReceiptTotals, { dates: r });
  return (
    <ChartCard title={t('dash.collectionsByMonth')} wide>
      {q.error !== null ? <Failed /> : q.data === undefined ? null : (
        <Bars caption={t('dash.collectionsByMonth')} categoryHead={t('dash.month')} categories={monthsIn(r.from, r.to).map(monthOf)}
          series={[{ name: t('dash.collections'), tone: 1, values: monthsIn(r.from, r.to).map((ym) => q.data.months.find((m) => m.month === ym)?.total ?? '0.00') }]} />
      )}
    </ChartCard>
  );
}

export default function OwnerDashboardPage() {
  const { permissions } = useMe();
  const today = indiaDate(new Date());
  const [which, setWhich] = useState<Which>('month');
  const r = rangeOf(which, today);
  // GST-only or sales-only people land here from an old link: say so, and the tabs lead on.
  const periodic = ['reports:read', 'payments:read', 'jobs:read', 'jobs:reports'].some((k) => permissions.includes(k));
  const none = !periodic && !['sales:dashboard', 'leads:read'].some((k) => permissions.includes(k));
  return (
    <div className="dash">
      <div>
        <h1>{t('dash.title')}</h1>
        <p className="dash-lede">{t('dash.ownerLede', { date: formatDate(today) })}</p>
        <Tabs />
        {!periodic ? null : <label className="dash-period">{t('dash.period')}
          <select value={which} onChange={(e) => setWhich(e.currentTarget.value as Which)}>
            {PERIODS.map((p) => <option key={p} value={p}>{t(`dash.p.${p}`)}</option>)}
          </select>
        </label>}
      </div>
      {none ? <p>{t('dash.nothing')}</p> : <section aria-label={t('dash.figures')} className="dash-kpis"><Today /><Tiles r={r} /></section>}
      {permissions.includes('payments:read') ? <section aria-label={t('dash.charts')} className="dash-charts"><Collections r={r} /></section> : null}
    </div>
  );
}
