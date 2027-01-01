'use client';
// The service dashboard (RAD-189, ADR-011 §11): the workshop's figures for the service head. Tiles, charts that each carry
// a table of their figures for screen readers (the dashboard's own charts), the deadline alerts and two lists. The money (value
// pending, what is owed, the revenue) is sent only to one who holds jobs:reports, as are the technicians' figures. A technician
// sees the same at their own jobs.
import { HomeLink, PageState } from '../../../../components/ui/page-state.tsx';
import { formatDate, formatMoment, formatMoney } from '@radcore/lib-common';
import { DASHBOARD_LIST_SIZE, getJobDashboard, getJobRevenue } from '@radcore/lib-service/contract';
import Link from 'next/link';
import type { z } from 'zod';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../lib/i18n/index.ts';
import { Bars, ChartCard, Donut, StackedBars, type Tone } from '../../dashboard/charts.tsx';
import { Card, Opens } from '../../dashboard/parts.tsx';
import '../../../../components/ui/table/table.css';
import '../../dashboard/dashboard.css';
import { StackBox } from '../../../../components/ui/table/table.tsx';

type Job = z.output<typeof getJobDashboard.output>['quotes'][number];
type Alert = z.output<typeof getJobDashboard.output>['alerts'][number];
type Owing = NonNullable<z.output<typeof getJobDashboard.output>['money']>['unpaid'][number];
type Revenue = z.output<typeof getJobRevenue.output>;
const TONES: readonly Tone[] = [1, 2, 3, 4];
const count = (v: string) => v;

function Tile({ label, value, tint, href }: { label: string; value: string; tint: 0 | Tone; href?: string }) {
  return (
    <Card tint={tint} label={label}>
      <p className="dash-kpi-value"><Opens href={href}>{value}</Opens></p>
    </Card>
  );
}

function JobList({ title, jobs, empty }: { title: string; jobs: readonly Job[]; empty: string }) {
  return (
    <section className="dash-card">
      <h2>{title}</h2>
      {jobs.length === 0 ? <p>{empty}</p> : (
        <StackBox stack><div className="kit-table-scroll" role="region" aria-label={title} tabIndex={0}>
          <table>
            <caption className="visually-hidden">{title}</caption>
            <thead><tr>
              <th scope="col">{t('jobs.queue.col.number')}</th><th scope="col">{t('jobs.queue.col.customer')}</th>
              <th scope="col">{t('jobs.queue.col.model')}</th><th scope="col" className="kit-numeric">{t('jobs.register.col.days')}</th>
            </tr></thead>
            <tbody>{jobs.map((j) => (
              <tr key={j.id}>
                <th scope="row" data-label={t('jobs.queue.col.number')}><Link href={`/workshop/jobs/${j.id}`}>{j.number ?? '—'}</Link></th>
                <td data-label={t('jobs.queue.col.customer')}>{j.customer ?? '—'}</td><td data-label={t('jobs.queue.col.model')}>{j.model}</td><td className="kit-numeric" data-label={t('jobs.register.col.days')}>{j.daysOpen}</td>
              </tr>
            ))}</tbody>
          </table>
        </div></StackBox>
      )}
    </section>
  );
}

function AlertList({ alerts }: { alerts: readonly Alert[] }) {
  return (
    <section className="dash-card">
      <h2>{t('jobs.dash.alertsList')}</h2>
      {alerts.length === 0 ? <p>{t('jobs.dash.noAlerts')}</p> : (
        <StackBox stack><div className="kit-table-scroll" role="region" aria-label={t('jobs.dash.alertsList')} tabIndex={0}>
          <table>
            <caption className="visually-hidden">{t('jobs.dash.alertsList')}</caption>
            <thead><tr>
              <th scope="col">{t('jobs.queue.col.number')}</th><th scope="col">{t('jobs.queue.col.customer')}</th>
              <th scope="col">{t('jobs.queue.col.model')}</th><th scope="col">{t('jobs.dash.due')}</th><th scope="col">{t('jobs.queue.col.status')}</th>
            </tr></thead>
            <tbody>{alerts.map((j) => (
              <tr key={j.id}>
                <th scope="row" data-label={t('jobs.queue.col.number')}><Link href={`/workshop/jobs/${j.id}`}>{j.number ?? '—'}</Link></th>
                <td data-label={t('jobs.queue.col.customer')}>{j.customer ?? '—'}</td><td data-label={t('jobs.queue.col.model')}>{j.model}</td><td data-label={t('jobs.dash.due')}>{formatMoment(j.clock.dueAt)}</td>
                <td data-label={t('jobs.queue.col.status')}>{t(`jobs.clock.state.${j.clock.state}` as MessageKey)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div></StackBox>
      )}
      {alerts.length >= DASHBOARD_LIST_SIZE ? <p>{t('jobs.dash.firstN', { n: String(DASHBOARD_LIST_SIZE) })}</p> : null}
    </section>
  );
}

function OwingList({ jobs }: { jobs: readonly Owing[] }) {
  return (
    <section className="dash-card">
      <h2>{t('jobs.dash.unpaidList')}</h2>
      {jobs.length === 0 ? <p>{t('jobs.dash.noUnpaid')}</p> : (
        <StackBox stack><div className="kit-table-scroll" role="region" aria-label={t('jobs.dash.unpaidList')} tabIndex={0}>
          <table>
            <caption className="visually-hidden">{t('jobs.dash.unpaidList')}</caption>
            <thead><tr>
              <th scope="col">{t('jobs.queue.col.number')}</th><th scope="col">{t('jobs.queue.col.customer')}</th>
              <th scope="col" className="kit-numeric">{t('jobs.dash.billed')}</th><th scope="col" className="kit-numeric">{t('jobs.dash.owedCol')}</th>
            </tr></thead>
            <tbody>{jobs.map((j) => (
              <tr key={j.id}>
                <th scope="row" data-label={t('jobs.queue.col.number')}><Link href={`/workshop/jobs/${j.id}`}>{j.number ?? '—'}</Link></th>
                <td data-label={t('jobs.queue.col.customer')}>{j.customer ?? '—'}</td><td className="kit-numeric" data-label={t('jobs.dash.billed')}>{formatMoney(j.billed)}</td><td className="kit-numeric" data-label={t('jobs.dash.owedCol')}>{formatMoney(j.owed)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div></StackBox>
      )}
      {jobs.length >= DASHBOARD_LIST_SIZE ? <p>{t('jobs.dash.firstOwing', { n: String(DASHBOARD_LIST_SIZE) })}</p> : null}
    </section>
  );
}

function RevenueTable({ title, lines, none = t('jobs.rev.none') }: { title: string; lines: Revenue['models']; none?: string }) {
  return (
    <StackBox stack><div className="kit-table-scroll" role="region" aria-label={title} tabIndex={0}>
      <table>
        <caption className="visually-hidden">{title}</caption>
        <thead><tr><th scope="col">{title}</th><th scope="col" className="kit-numeric">{t('jobs.rev.jobs')}</th><th scope="col" className="kit-numeric">{t('jobs.rev.revenue')}</th></tr></thead>
        <tbody>{lines.map((l) => <tr key={l.name}><th scope="row">{l.name === '' ? none : l.name}</th><td className="kit-numeric" data-label={t('jobs.rev.jobs')}>{l.jobs}</td><td className="kit-numeric" data-label={t('jobs.rev.revenue')}>{formatMoney(l.revenue)}</td></tr>)}</tbody>
      </table>
    </div></StackBox>
  );
}

function RevenueSection({ r }: { r: Revenue }) {
  return (
    <section className="dash-card">
      <h2>{t('jobs.rev.title')}</h2>
      <p>{t('jobs.rev.range', { from: formatDate(r.from), to: formatDate(r.to), total: formatMoney(r.total) })}</p>
      {r.models.length === 0 ? <p>{t('jobs.rev.empty')}</p> : <>
        <RevenueTable title={t('jobs.rev.technician')} lines={r.technicians} />
        <RevenueTable title={t('jobs.rev.model')} lines={r.models} />
        <RevenueTable title={t('jobs.rev.category')} lines={r.categories} none={t('jobs.rev.other')} />
      </>}
    </section>
  );
}

/** The product types as slices: the colours are 4, so a fifth type and the rest are one "Other". */
const sliceTypes = (types: readonly { name: string; n: number }[]) => {
  const head = types.length <= TONES.length ? types : types.slice(0, TONES.length - 1);
  const rest = types.length <= TONES.length ? [] : types.slice(TONES.length - 1);
  return [...head.map((x) => ({ name: x.name, n: x.n })), ...(rest.length === 0 ? [] : [{ name: t('jobs.dash.other'), n: rest.reduce((s, x) => s + x.n, 0) }])];
};

export default function ServiceDashboardPage() {
  const perms = useMe().permissions;
  const may = perms.includes('jobs:read');
  const q = useApiQuery(getJobDashboard, {}, { enabled: may });
  const rev = useApiQuery(getJobRevenue, {}, { enabled: may && perms.includes('jobs:reports') });
  if (!may) return <PageState title={t('jobs.dash.title')} action={<HomeLink />}><p>{t('jobs.cannot')}</p></PageState>;
  const d = q.data;
  return (
    <div className="dash">
      <div>
        <h1>{t('jobs.dash.title')}</h1>
        <p className="dash-lede">{t('jobs.dash.lede')}</p>
      </div>
      {q.error !== null ? <p role="alert" className="kit-form-alert">{t('dash.failed')}</p> : d === undefined ? <p>{t('loading')}</p> : (
        <>
          <section aria-label={t('dash.figures')} className="dash-kpis">
            <Tile tint={0} label={t('jobs.dash.open')} href="/workshop/jobs" value={String(d.tiles.open)} />
            <Tile tint={2} label={t('jobs.dash.overdue')} href="/workshop/jobs?show=overdue" value={String(d.tiles.overdue)} />
            {d.money === null ? null : <Tile tint={4} label={t('jobs.dash.pending')} value={formatMoney(d.money.pending)} />}
            {d.money === null ? null : <Tile tint={2} label={t('jobs.dash.owed')} value={formatMoney(d.money.owed)} />}
            <Tile tint={1} label={t('jobs.dash.quotes')} href="/workshop/jobs?stage=quote" value={String(d.tiles.quotes)} />
            <Tile tint={3} label={t('jobs.dash.oldest')} value={d.tiles.oldestDays === null ? '—' : t('jobs.dash.days', { n: String(d.tiles.oldestDays) })} />
          </section>
          <section aria-label={t('dash.charts')} className="dash-charts">
            <ChartCard title={t('jobs.dash.weeks')} wide>
              <Bars thin caption={t('jobs.dash.weeks')} categoryHead={t('jobs.dash.week')} format={count}
                categories={d.weeks.map((w) => formatDate(w.weekStart))} series={[
                  { name: t('jobs.dash.received'), tone: 1, values: d.weeks.map((w) => String(w.received)) },
                  { name: t('jobs.dash.handedBack'), tone: 2, values: d.weeks.map((w) => String(w.handedBack)) },
                ]} />
            </ChartCard>
            <ChartCard title={t('jobs.dash.stages')}>
              {/* One bar a row, so a stage's name never runs into the next. */}
              <StackedBars caption={t('jobs.dash.stages')} rowHead={t('jobs.queue.col.status')} format={count} extra={[]}
                parts={[{ name: t('jobs.dash.open'), tone: 1 }]}
                rows={d.stages.map((s) => ({ name: t(`jobs.status.${s.status}` as MessageKey), values: [String(s.n)], extra: [] }))} />
            </ChartCard>
            <ChartCard title={t('jobs.dash.types')}>
              <Donut caption={t('jobs.dash.types')} nameHead={t('jobs.dash.type')} valueHead={t('jobs.dash.open')} shareHead={t('jobs.dash.share')}
                centre={String(d.tiles.open)} format={count}
                slices={sliceTypes(d.types).map((x, i) => ({ name: x.name, value: String(x.n), tone: TONES[i % TONES.length] ?? 1 }))} />
            </ChartCard>
            {perms.includes('jobs:reports') ? <ChartCard title={t('jobs.dash.technicians')}>
              {d.technicians.length === 0 ? <p>{t('jobs.dash.noneHanded')}</p> : (
                <StackBox stack><div className="kit-table-scroll" role="region" aria-label={t('jobs.dash.technicians')} tabIndex={0}>
                  <table>
                    <caption className="visually-hidden">{t('jobs.dash.technicians')}</caption>
                    <thead><tr>
                      <th scope="col">{t('jobs.register.col.technician')}</th><th scope="col" className="kit-numeric">{t('jobs.dash.handedBack')}</th>
                      <th scope="col" className="kit-numeric">{t('jobs.dash.turnaround')}</th><th scope="col" className="kit-numeric">{t('jobs.dash.late')}</th>
                      <th scope="col" className="kit-numeric">{t('jobs.dash.onTime')}</th>
                    </tr></thead>
                    <tbody>{d.technicians.map((x) => (
                      <tr key={x.technician.id}><th scope="row">{x.technician.displayName ?? '—'}</th><td className="kit-numeric" data-label={t('jobs.dash.handedBack')}>{x.handedBack}</td><td className="kit-numeric" data-label={t('jobs.dash.turnaround')}>{x.averageDays}</td><td className="kit-numeric" data-label={t('jobs.dash.late')}>{x.late}</td>
                        <td className="kit-numeric" data-label={t('jobs.dash.onTime')}>{x.onTimePercent === null ? '—' : `${x.onTimePercent}%`}</td></tr>
                    ))}</tbody>
                  </table>
                </div></StackBox>
              )}
            </ChartCard> : null}
          </section>
          <AlertList alerts={d.alerts} />
          {d.money === null ? null : <OwingList jobs={d.money.unpaid} />}
          {rev.error !== null ? <p role="alert" className="kit-form-alert">{t('dash.failed')}</p> : rev.data === undefined ? null : <RevenueSection r={rev.data} />}
          <JobList title={t('jobs.dash.quotesList')} jobs={d.quotes} empty={t('jobs.dash.noQuotes')} />
          <JobList title={t('jobs.dash.oldList')} jobs={d.old} empty={t('jobs.dash.noOld')} />
        </>
      )}
    </div>
  );
}
