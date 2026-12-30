'use client';
// The HR dashboard (RAD-211): headcount and open hiring for whoever reads employees; payroll totals only with pay:read, the
// payroll month list answering them null without it. Payroll (P1) has landed, so the pay tiles are here too.
import { listEmployees, listOpenings } from '@radcore/lib-hr/contract';
import { listPayrollMonths } from '@radcore/lib-payroll/contract';
import { formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import { useEffect } from 'react';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { useApiList, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { Bars, ChartCard } from '../charts.tsx';
import { Card, Failed, Gate, Note, Opens, Tabs } from '../parts.tsx';
import { latestPaid } from '../payroll-months.ts';
import '../dashboard.css';

const MONTH = new Intl.DateTimeFormat('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' });

/** Every active employee, 200 a page: the list has no total, so the count is the pages read to their end. */
function Headcount() {
  const list = useApiList(listEmployees, { filter: { status: 'active' } }, { limit: 200 });
  useEffect(() => { if (list.hasNextPage && !list.isFetchingNextPage) list.fetchNextPage(); });
  return (
    <Card tint={0} label={t('dash.headcount')}>
      {list.error !== null ? <Failed /> : list.isPending || list.hasNextPage ? null : <p className="dash-kpi-value"><Opens href="/hr/employees">{list.items.length}</Opens></p>}
      <Note>{t(list.items.length === 1 ? 'dash.activeEmployees.one' : 'dash.activeEmployees.other')}</Note>
    </Card>
  );
}

export default function HrDashboardPage() {
  return <Gate perm="employees:read"><HrDashboard /></Gate>;
}

function HrDashboard() {
  const { permissions } = useMe();
  const today = indiaDate(new Date());
  const openings = useApiQuery(listOpenings, {});
  const pay = useApiQuery(listPayrollMonths, {}, { enabled: permissions.includes('pay:read') });
    const paid = latestPaid(pay.data?.items ?? []);
  const last = paid.at(-1);
  return (
    <div className="dash">
      <div>
        <h1>{t('dash.title')}</h1>
        <p className="dash-lede">{t('dash.hrLede', { date: formatDate(today) })}</p>
        <Tabs />
      </div>
      <section aria-label={t('dash.figures')} className="dash-kpis">
        <Headcount />
        <Card tint={1} label={t('dash.openOpenings')}>
          {openings.error !== null ? <Failed /> : openings.data === undefined ? null : <p className="dash-kpi-value">{openings.data.openings.filter((o) => o.open).length}</p>}
          <Note>{t('dash.asAt', { date: formatDate(today) })}</Note>
        </Card>
        {permissions.includes('pay:read') ? (
          <Card tint={2} label={t('dash.lastPayroll')}>
            {pay.error !== null ? <Failed /> : last === undefined ? null : <p className="dash-kpi-value">{formatMoney(last.total!)}</p>}
            {pay.data !== undefined && last === undefined ? <Note>{t('dash.noPayroll')}</Note> : null}
            {last === undefined ? null : <Note>{MONTH.format(new Date(`${last.month}-01T00:00:00Z`))} · {t(`dash.payroll.${last.status}`)}</Note>}
          </Card>
        ) : null}
      </section>
      {permissions.includes('pay:read') && paid.length > 0 ? (
        <section aria-label={t('dash.charts')} className="dash-charts">
          <ChartCard title={t('dash.payrollByMonth')} wide>
            <Bars caption={t('dash.payrollByMonth')} categoryHead={t('dash.month')} categories={paid.map((m) => MONTH.format(new Date(`${m.month}-01T00:00:00Z`)))}
              series={[{ name: t('dash.payrollTotal'), tone: 1, values: paid.map((m) => m.total!) }]} />
          </ChartCard>
        </section>
      ) : null}
    </div>
  );
}
