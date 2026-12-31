'use client';
// The sales dashboard (RAD-211): the posted invoices by month and by payment status, from GET /sales/dashboard, at the
// record scope the invoice list has, so a seller sees their own. Totals include GST, as the invoice list's do. No cost or
// margin is read here.
import { countSalesDrafts, getSalesDashboard } from '@radcore/lib-sales/contract';
import { dec, formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { ChartCard, StackedBars } from '../charts.tsx';
import { Card, Failed, Gate, lastMonths, monthName, Note, Opens, Tabs } from '../parts.tsx';
import '../dashboard.css';

const MONTH = new Intl.DateTimeFormat('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' });
const inv = (n: number) => t(n === 1 ? 'dash.invoiceCount.one' : 'dash.invoiceCount.other', { count: String(n) });
const monthOf = (ym: string) => MONTH.format(new Date(`${ym}-01T00:00:00Z`));

export default function SalesDashboardPage() {
  return <Gate perm="sales:read"><SalesDashboard /></Gate>;
}

/** What credit notes take off a figure, and what's left; nothing to say when there are none. */
const credits = (of: { total: string; credited: string } | undefined) => (of === undefined || dec(of.credited).isZero() ? ''
  : ` · ${t('dash.netOfCredits', { credited: formatMoney(of.credited), net: formatMoney(dec(of.total).minus(of.credited).toFixed(2)) })}`);

function SalesDashboard() {
  const today = indiaDate(new Date());
  const months = lastMonths(today);
  const first = months[0]!;
  const now = months.at(-1)!;
  const q = useApiQuery(getSalesDashboard, { dates: { from: first.start, to: today } });
  const drafts = useApiQuery(countSalesDrafts, {});
  const current = q.data?.months.find((m) => m.month === now.label);
  const posted = (from: string) => `/sales/invoices?status=posted&from=${from}&to=${today}`;
  return (
    <div className="dash">
      <div>
        <h1>{t('dash.title')}</h1>
        <p className="dash-lede">{t('dash.salesLede', { date: formatDate(today) })}</p>
        <Tabs />
      </div>
      <section aria-label={t('dash.figures')} className="dash-kpis">
        <Card tint={0} label={t('dash.invoicedMonth', { month: monthName(now) })}>
          {q.error !== null ? <Failed /> : q.data === undefined ? null : <p className="dash-kpi-value"><Opens href={posted(now.start)}>{formatMoney(current?.total ?? '0')}</Opens></p>}
          <Note>{q.data === undefined ? '' : `${inv(current?.count ?? 0)} · `}{t('dash.withGst')}{credits(current)}</Note>
        </Card>
        <Card tint={1} label={t('dash.invoiced6')}>
          {q.error !== null ? <Failed /> : q.data === undefined ? null : <p className="dash-kpi-value"><Opens href={posted(first.start)}>{formatMoney(q.data.total)}</Opens></p>}
          <Note>{q.data === undefined ? '' : `${inv(q.data.count)} · `}{t('dash.withGst')} · {formatDate(first.start)} – {formatDate(today)}{credits(q.data)}</Note>
        </Card>
        <Card tint={2} label={t('dash.draftInvoices')}>
          {drafts.error !== null ? <Failed /> : drafts.data === undefined ? null : <p className="dash-kpi-value"><Opens href="/sales/invoices?status=draft">{drafts.data.invoices}</Opens></p>}
          <Note>{drafts.data === undefined ? '' : <Opens alone href="/sales/deliveries?status=draft">{t(drafts.data.deliveries === 1 ? 'dash.draftDeliveries.one' : 'dash.draftDeliveries.other', { count: String(drafts.data.deliveries) })}</Opens>}</Note>
        </Card>
      </section>
      <section aria-label={t('dash.charts')} className="dash-charts">
        <ChartCard title={t('dash.byStatus')}>
          {q.error !== null ? <Failed /> : q.data === undefined ? null : (
            <StackedBars caption={t('dash.byStatus')} rowHead={t('dash.month')}
              parts={[{ name: t('dash.s.not_paid'), tone: 3 }, { name: t('dash.s.partially_paid'), tone: 4 }, { name: t('dash.s.paid'), tone: 2 }, { name: t('dash.s.reversed'), tone: 1 }]}
              extra={[t('dash.invoiced'), t('dash.credited')]}
              rows={months.map((s) => { const m = q.data.months.find((x) => x.month === s.label); return { name: monthOf(s.label), values: [m?.byStatus.not_paid ?? '0.00', m?.byStatus.partially_paid ?? '0.00', m?.byStatus.paid ?? '0.00', m?.byStatus.reversed ?? '0.00'], extra: [m?.total ?? '0.00', m?.credited ?? '0.00'] }; })} />
          )}
        </ChartCard>
      </section>
    </div>
  );
}
