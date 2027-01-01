'use client';
// The sales dashboard (RAD-211): the posted invoices by month and by payment status, from GET /sales/dashboard, at the
// record scope the invoice list has, so a seller sees their own. Totals include GST, as the invoice list's do. No cost or
// margin is read here.
import { countSalesDrafts, getSalesDashboard } from '@radcore/lib-sales/contract';
import { dec, formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { ChartCard, StackedBars } from '../charts.tsx';
import { Card, Failed, Gate, lastMonths, monthName, Note, Opens, Tabs } from '../parts.tsx';
import '../dashboard.css';

const MONTH = new Intl.DateTimeFormat('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' });
const inv = (n: number) => t(n === 1 ? 'dash.invoiceCount.one' : 'dash.invoiceCount.other', { count: String(n) });
const monthOf = (ym: string) => MONTH.format(new Date(`${ym}-01T00:00:00Z`));

export default function SalesDashboardPage() {
  return <Gate perm="sales:dashboard"><SalesDashboard /></Gate>;
}

/** Sales: what was invoiced, less its credit notes. */
const sales = (of: { total: string; credited: string }) => dec(of.total).minus(of.credited).toFixed(2);
const NONE = { total: '0.00', credited: '0.00' };

/** Under a sales figure: the invoiced amount, which opens the invoices it adds up, and the credit notes taken off. */
function Parts({ of, href }: { of: { total: string; credited: string }; href: string }) {
  return <Note><Opens alone href={href}>{t('dash.invoicedAmount', { amount: formatMoney(of.total) })}</Opens> · {t('dash.creditedAmount', { amount: formatMoney(of.credited) })}</Note>;
}

function SalesDashboard() {
  const today = indiaDate(new Date());
  const months = lastMonths(today);
  const first = months[0]!;
  const now = months.at(-1)!;
  const q = useApiQuery(getSalesDashboard, { dates: { from: first.start, to: today } });
  const drafts = useApiQuery(countSalesDrafts, {});
  const mayInvoice = useMe().permissions.includes('invoices:write');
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
        <Card tint={0} label={t('dash.soldMonth', { month: monthName(now) })}>
          {q.error !== null ? <Failed /> : q.data === undefined ? null : <p className="dash-kpi-value">{formatMoney(sales(current ?? NONE))}</p>}
          {q.data === undefined ? null : <Parts of={current ?? NONE} href={posted(now.start)} />}
          <Note>{q.data === undefined ? '' : `${inv(current?.count ?? 0)} · `}{t('dash.withGst')}</Note>
        </Card>
        <Card tint={1} label={t('dash.sold6')}>
          {q.error !== null ? <Failed /> : q.data === undefined ? null : <p className="dash-kpi-value">{formatMoney(sales(q.data))}</p>}
          {q.data === undefined ? null : <Parts of={q.data} href={posted(first.start)} />}
          <Note>{q.data === undefined ? '' : `${inv(q.data.count)} · `}{t('dash.withGst')} · {formatDate(first.start)} – {formatDate(today)}</Note>
        </Card>
        <Card tint={2} label={t('dash.draftInvoices')}>
          {drafts.error !== null ? <Failed /> : drafts.data === undefined ? null : <p className="dash-kpi-value"><Opens href="/sales/invoices?status=draft">{drafts.data.invoices}</Opens></p>}
          <Note>{drafts.data === undefined ? '' : <Opens alone href="/sales/deliveries?status=draft">{t(drafts.data.deliveries === 1 ? 'dash.draftDeliveries.one' : 'dash.draftDeliveries.other', { count: String(drafts.data.deliveries) })}</Opens>}</Note>
          {mayInvoice && drafts.data !== undefined && drafts.data.toInvoice > 0 ? (
            <Note><Opens alone href="/sales/deliveries?status=to_invoice">{t(drafts.data.toInvoice === 1 ? 'dash.toInvoice.one' : 'dash.toInvoice.other', { count: String(drafts.data.toInvoice) })}</Opens></Note>
          ) : null}
        </Card>
      </section>
      <section aria-label={t('dash.charts')} className="dash-charts">
        <ChartCard title={t('dash.byStatus')}>
          {q.error !== null ? <Failed /> : q.data === undefined ? null : (
            <StackedBars caption={t('dash.byStatus')} rowHead={t('dash.month')}
              parts={[{ name: t('dash.s.not_paid'), tone: 3 }, { name: t('dash.s.partially_paid'), tone: 4 }, { name: t('dash.s.paid'), tone: 2 }, { name: t('dash.s.reversed'), tone: 1 }]}
              extra={[t('dash.invoiced'), t('dash.credited'), t('dash.sales')]}
              rows={months.map((s) => { const m = q.data.months.find((x) => x.month === s.label); return { name: monthOf(s.label), values: [m?.byStatus.not_paid ?? '0.00', m?.byStatus.partially_paid ?? '0.00', m?.byStatus.paid ?? '0.00', m?.byStatus.reversed ?? '0.00'], extra: [m?.total ?? '0.00', m?.credited ?? '0.00', sales(m ?? NONE)] }; })} />
          )}
        </ChartCard>
      </section>
    </div>
  );
}
