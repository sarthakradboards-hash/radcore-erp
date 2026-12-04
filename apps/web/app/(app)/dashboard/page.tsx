'use client';
// The dashboard (RAD-176): key figures and charts from the reports the app already serves, each card shown only to a
// role that holds the key its read needs, so a card never asks for what the server would refuse. Every figure is the
// server's: the cards sum or compare them exactly (decimals), and never estimate. Stock value shows only with
// cost:read, as the valuation masks it without (cost()).
import { profitAndLossContract, ageingContract, balanceSheetContract, listMoneyAccounts } from '@radcore/lib-accounts/contract';
import { getGstr3b } from '@radcore/lib-gst/contract';
import { listLocations, stockValuationContract } from '@radcore/lib-stock/contract';
import { addDays, dec, formatDate, formatMoney, indiaDate, period, sum, type Span } from '@radcore/lib-common';
import type { ReactNode } from 'react';
import { useMe } from '../../../components/shell/session-provider.tsx';
import { useApiQueries, useApiQuery } from '../../../lib/api/query.ts';
import { t } from '../../../lib/i18n/index.ts';
import { Area, Bars, ChartCard, Donut, StackedBars, type Tone } from './charts.tsx';
import './dashboard.css';

const MONTHS = 6;
const MONTH_NAME = new Intl.DateTimeFormat('en-IN', { month: 'short', timeZone: 'UTC' });
const monthName = (span: Span) => MONTH_NAME.format(new Date(`${span.start}T00:00:00Z`));

/** The last MONTHS months, oldest first, the current one to today. */
function lastMonths(today: string): Span[] {
  const out: Span[] = [];
  let m = period(today);
  for (let i = 0; i < MONTHS; i++) {
    out.unshift(i === 0 ? { ...m, end: today } : m);
    m = period(addDays(m.start, -1));
  }
  return out;
}

function Card({ tint, label, children }: { tint: 0 | Tone; label: string; children: ReactNode }) {
  return (
    <div className="dash-card dash-kpi" data-tint={tint}>
      <p className="dash-kpi-label">{label}</p>
      {children}
    </div>
  );
}

function Failed() {
  return <p role="alert" className="kit-form-alert">{t('dash.failed')}</p>;
}

/** This month against last, from the server's two figures: words as well as the arrow, never colour alone. */
function Change({ now, before, beforeMonth }: { now: string; before: string; beforeMonth: string }) {
  const c = dec(now).comparedTo(dec(before));
  const word = c > 0 ? t('dash.up') : c < 0 ? t('dash.down') : t('dash.same');
  return (
    <p className="dash-kpi-note">
      <span aria-hidden="true">{c > 0 ? '▲ ' : c < 0 ? '▼ ' : ''}</span>
      <span className="visually-hidden">{word}: </span>
      {t('dash.vsLast', { amount: formatMoney(before), month: beforeMonth })}
    </p>
  );
}

// Each part reads its own queries; parts asking the same thing share one request (TanStack Query's cache).
const plInputs = (months: Span[]) => months.map((m) => ({ from: m.start, to: m.end }));
const AGEING = (side: 'receivable' | 'payable') => ({ limit: 1, filter: { side } });
type Ageing = { balance: string; notDue: string; days1to30: string; days31to60: string; days61to90: string; over90: string; notOnABill: string };
const overdue = (a: Ageing) => sum([a.days1to30, a.days31to60, a.days61to90, a.over90]);

function BooksFigures({ months }: { months: Span[] }) {
  const pl = useApiQueries(profitAndLossContract, plInputs(months).slice(-2));
  const receivable = useApiQuery(ageingContract, AGEING('receivable'));
  const payable = useApiQuery(ageingContract, AGEING('payable'));
  const [before, now] = pl.map((q) => q.data);
  const [last, current] = months.slice(-2).map(monthName) as [string, string];
  const failed = pl.some((q) => q.error !== null);
  return (
    <>
      <Card tint={0} label={t('dash.salesMonth', { month: current })}>
        {failed ? <Failed /> : now === undefined ? null : <p className="dash-kpi-value">{formatMoney(now.totals.income)}</p>}
        {now !== undefined && before !== undefined ? <Change now={now.totals.income} before={before.totals.income} beforeMonth={last} /> : null}
      </Card>
      <Card tint={1} label={t('dash.profitMonth', { month: current })}>
        {failed ? <Failed /> : now === undefined ? null : <p className="dash-kpi-value">{formatMoney(now.totals.profit)}</p>}
        {now !== undefined && before !== undefined ? <Change now={now.totals.profit} before={before.totals.profit} beforeMonth={last} /> : null}
      </Card>
      {([['dash.toCollect', receivable, 2], ['dash.toPay', payable, 3]] as const).map(([label, q, tint]) => (
        <Card key={label} tint={tint} label={t(label)}>
          {q.error !== null ? <Failed /> : q.data === undefined ? null : (
            <>
              <p className="dash-kpi-value">{formatMoney(q.data.totals.balance)}</p>
              <p className="dash-kpi-note">{t('dash.overdue', { amount: formatMoney(overdue(q.data.totals)) })}</p>
            </>
          )}
        </Card>
      ))}
    </>
  );
}

function BooksCharts({ months }: { months: Span[] }) {
  const pl = useApiQueries(profitAndLossContract, plInputs(months));
  const receivable = useApiQuery(ageingContract, AGEING('receivable'));
  const payable = useApiQuery(ageingContract, AGEING('payable'));
  const names = months.map(monthName);
  const plFailed = pl.some((q) => q.error !== null);
  const loaded = pl.every((q) => q.data !== undefined);
  return (
    <>
      <ChartCard title={t('dash.incomeExpenses')} wide>
        {plFailed ? <Failed /> : !loaded ? null : (
          <Bars caption={t('dash.incomeExpenses')} categoryHead={t('dash.month')} categories={names} series={[
            { name: t('dash.income'), tone: 1, values: pl.map((q) => q.data!.totals.income) },
            { name: t('dash.expenses'), tone: 2, values: pl.map((q) => q.data!.totals.expenses) },
          ]} />
        )}
      </ChartCard>
      <ChartCard title={t('dash.ageing')}>
        {receivable.error !== null || payable.error !== null ? <Failed /> : receivable.data === undefined || payable.data === undefined ? null : (
          <StackedBars caption={t('dash.ageing')} rowHead={t('dash.side')}
            parts={[{ name: t('dash.notDue'), tone: 2 }, { name: t('dash.d1to30'), tone: 1 }, { name: t('dash.d31to60'), tone: 4 },
              { name: t('dash.d61to90'), tone: 3 }, { name: t('dash.over90'), tone: 3 }]}
            extra={[t('dash.notOnABill'), t('dash.balance')]}
            rows={([[t('dash.toCollect'), receivable.data.totals], [t('dash.toPay'), payable.data.totals]] as const).map(([name, a]) => ({
              name, values: [a.notDue, a.days1to30, a.days31to60, a.days61to90, a.over90], extra: [a.notOnABill, a.balance],
            }))} />
        )}
      </ChartCard>
      <ChartCard title={t('dash.profitByMonth')} wide>
        {plFailed ? <Failed /> : !loaded ? null : (
          <Area caption={t('dash.profitByMonth')} categoryHead={t('dash.month')} categories={names}
            series={{ name: t('dash.profit'), tone: 1, values: pl.map((q) => q.data!.totals.profit) }} />
        )}
      </ChartCard>
    </>
  );
}

const TONES: readonly Tone[] = [1, 2, 3, 4];
const STOCK = { limit: 1, filter: {} };

function StockFigure() {
  const total = useApiQuery(stockValuationContract, STOCK);
  return (
    <Card tint={4} label={t('dash.stockValue')}>
      {total.error !== null ? <Failed /> : typeof total.data?.totals.value === 'string'
        ? <p className="dash-kpi-value">{formatMoney(total.data.totals.value)}</p> : null}
    </Card>
  );
}

/** Stock value by place: one valuation read per active place, each total the server's. */
function StockChart() {
  const total = useApiQuery(stockValuationContract, STOCK);
  const places = useApiQuery(listLocations, { limit: 20, filter: { status: 'active' } });
  const items = places.data?.items ?? [];
  const byPlace = useApiQueries(stockValuationContract, items.map((p) => ({ limit: 1, filter: { locationId: p.id } })), { enabled: items.length > 0 });
  const slices = items.map((p, i) => ({ name: p.name, value: byPlace[i]?.data?.totals.value, tone: TONES[i % TONES.length]! }))
    .filter((s): s is { name: string; value: string; tone: Tone } => typeof s.value === 'string' && !dec(s.value).isZero());
  return (
    <ChartCard title={t('dash.stockByPlace')}>
      {total.error !== null || places.error !== null || byPlace.some((q) => q.error !== null) ? <Failed />
        : places.data === undefined || byPlace.some((q) => q.data === undefined) || typeof total.data?.totals.value !== 'string' ? null : (
          <Donut caption={t('dash.stockByPlace')} nameHead={t('dash.place')} valueHead={t('dash.value')} shareHead={t('dash.share')}
            centre={formatMoney(total.data.totals.value)} slices={slices} />
        )}
    </ChartCard>
  );
}

/** Cash in hand and each bank: their balances on the balance sheet today. */
function CashBank() {
  const accounts = useApiQuery(listMoneyAccounts, {});
  const sheet = useApiQuery(balanceSheetContract, {});
  if (accounts.error !== null || sheet.error !== null) return <Card tint={0} label={t('dash.cashBank')}><Failed /></Card>;
  if (accounts.data === undefined || sheet.data === undefined) return <Card tint={0} label={t('dash.cashBank')}>{null}</Card>;
  const ids = new Set(accounts.data.items.map((a) => a.id));
  const rows = sheet.data.assets.filter((a) => ids.has(a.accountId));
  return (
    <Card tint={0} label={t('dash.cashBank')}>
      <p className="dash-kpi-value">{formatMoney(sum(rows.map((r) => r.amount)))}</p>
      <ul className="dash-kpi-list">{rows.map((r) => <li key={r.accountId}>{r.name}: {formatMoney(r.amount)}</li>)}</ul>
    </Card>
  );
}

const HEADS = ['igst', 'cgst', 'sgst', 'cess'] as const;

/** This month's GSTR-3B table 6.1: what's left to pay in cash, and the credit carried. */
function GstFigure({ month }: { month: Span }) {
  const q = useApiQuery(getGstr3b, { month: month.label });
  const r = q.data?.t61;
  return (
    <Card tint={3} label={t('dash.gstDue', { month: monthName(month) })}>
      {q.error !== null ? <Failed /> : r === undefined ? null : (
        <>
          <p className="dash-kpi-value">{formatMoney(sum(HEADS.map((h) => r.cash[h])))}</p>
          <p className="dash-kpi-note">{t('dash.gstCarried', { amount: formatMoney(sum(HEADS.map((h) => r.carried[h]))) })}</p>
        </>
      )}
    </Card>
  );
}

/** The same table 6.1: tax owed against the input credit, head by head. */
function GstChart({ month }: { month: Span }) {
  const q = useApiQuery(getGstr3b, { month: month.label });
  const title = t('dash.gstChart', { month: monthName(month) });
  const r = q.data?.t61;
  return (
    <ChartCard title={title}>
      {q.error !== null ? <Failed /> : r === undefined ? null : (
        <Bars narrow caption={title} categoryHead={t('dash.tax')} categories={HEADS.map((h) => h.toUpperCase())} series={[
          { name: t('dash.owed'), tone: 3, values: HEADS.map((h) => r.liability[h]) },
          { name: t('dash.credit'), tone: 2, values: HEADS.map((h) => r.creditAvailable[h]) },
        ]} />
      )}
    </ChartCard>
  );
}

export default function DashboardPage() {
  const { permissions } = useMe();
  const has = (key: string) => permissions.includes(key);
  const today = indiaDate(new Date());
  const months = lastMonths(today);
  const month = months.at(-1)!;
  const reports = has('reports:read');
  const stock = reports && has('cost:read') && has('locations:read');
  const money = reports && has('money_accounts:read');
  const gst = has('gst:returns');
  return (
    <div className="dash">
      <div>
        <h1>{t('dash.title')}</h1>
        <p className="dash-lede">{t('dash.lede', { date: formatDate(today) })}</p>
      </div>
      {!reports && !gst ? <p>{t('dash.nothing')}</p> : (
        <>
          <section aria-label={t('dash.figures')} className="dash-kpis">
            {reports ? <BooksFigures months={months} /> : null}
            {money ? <CashBank /> : null}
            {stock ? <StockFigure /> : null}
            {gst ? <GstFigure month={month} /> : null}
          </section>
          <section aria-label={t('dash.charts')} className="dash-charts">
            {reports ? <BooksCharts months={months} /> : null}
            {stock ? <StockChart /> : null}
            {gst ? <GstChart month={month} /> : null}
          </section>
        </>
      )}
    </div>
  );
}
