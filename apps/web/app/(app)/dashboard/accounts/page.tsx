'use client';
// The accounts dashboard (RAD-176, moved from /dashboard by RAD-211): key figures and charts from the reports the app already serves, each card shown only to a
// role that holds the key its read needs, so a card never asks for what the server would refuse. Every figure is the
// server's: the cards sum or compare them exactly (decimals), and never estimate. Stock value is on the stores dashboard.
import { profitAndLossContract, ageingContract, balanceSheetContract, listGstFilings, listMoneyAccounts, listToPay } from '@radcore/lib-accounts/contract';
import { getGstr3b } from '@radcore/lib-gst/contract';
import { dec, financialYear, formatDate, formatMoney, indiaDate, sum, type Span } from '@radcore/lib-common';
import Link from 'next/link';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { useApiList, useApiQueries, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { Area, Bars, ChartCard, StackedBars } from '../charts.tsx';
import { Card, Failed, lastMonths, monthName, Opens, Tabs } from '../parts.tsx';
import { dated } from '../../../../components/ui/dated.tsx';
import '../dashboard.css';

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
  // What we owe is To pay's: an advance with one supplier doesn't lower another's balance (D-048).
  const payable = useApiQuery(listToPay, { filter: {}, limit: 1 });
  const [before, now] = pl.map((q) => q.data);
  const [last, current] = months.slice(-2).map(monthName) as [string, string];
  const failed = pl.some((q) => q.error !== null);
  const month = months.at(-1)!;
  const report = `/accounts/reports/profit-and-loss?from=${month.start}&to=${month.end}`;
  return (
    <>
      <Card tint={0} label={t('dash.salesMonth', { month: current })}>
        {failed ? <Failed /> : now === undefined ? null : <p className="dash-kpi-value"><Opens href={report}>{formatMoney(now.totals.income)}</Opens></p>}
        {now !== undefined && before !== undefined ? <Change now={now.totals.income} before={before.totals.income} beforeMonth={last} /> : null}
      </Card>
      <Card tint={1} label={t('dash.profitMonth', { month: current })}>
        {failed ? <Failed /> : now === undefined ? null : <p className="dash-kpi-value"><Opens href={report}>{formatMoney(now.totals.profit)}</Opens></p>}
        {now !== undefined && before !== undefined ? <Change now={now.totals.profit} before={before.totals.profit} beforeMonth={last} /> : null}
      </Card>
      <Card tint={2} label={t('dash.toCollect')}>
        {receivable.error !== null ? <Failed /> : receivable.data === undefined ? null : (
          <>
            <p className="dash-kpi-value"><Opens href="/accounts/reports/ageing?side=receivable">{formatMoney(receivable.data.totals.balance)}</Opens></p>
            <p className="dash-kpi-note">{t('dash.overdue', { amount: formatMoney(overdue(receivable.data.totals)) })}</p>
          </>
        )}
      </Card>
      <Card tint={3} label={t('dash.toPay')}>
        {payable.error !== null ? <Failed /> : payable.data === undefined ? null : (
          <>
            <p className="dash-kpi-value"><Opens href="/accounts/to-pay">{formatMoney(payable.data.totals.outstanding)}</Opens></p>
            <p className="dash-kpi-note">{t('dash.overdue', { amount: formatMoney(payable.data.totals.overdue) })}</p>
            {dec(payable.data.totals.advances).isZero() ? null : <p className="dash-kpi-note">{t('books.toPay.advances')} {formatMoney(payable.data.totals.advances)}</p>}
          </>
        )}
      </Card>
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

/** Cash in hand and each bank: their balances on the balance sheet today. */
function CashBank() {
  const mayLedger = useMe().permissions.includes('journal:read');
  const accounts = useApiQuery(listMoneyAccounts, {});
  const sheet = useApiQuery(balanceSheetContract, {});
  if (accounts.error !== null || sheet.error !== null) return <Card tint={0} label={t('dash.cashBank')}><Failed /></Card>;
  if (accounts.data === undefined || sheet.data === undefined) return <Card tint={0} label={t('dash.cashBank')}>{null}</Card>;
  const ids = new Set(accounts.data.items.map((a) => a.id));
  const rows = sheet.data.assets.filter((a) => ids.has(a.accountId));
  const today = indiaDate(new Date());
  const ledger = (id: string) => (mayLedger ? `/accounts/reports/ledger?accountId=${id}&from=${financialYear(today).start}&to=${today}` : undefined);
  return (
    <Card tint={0} label={t('dash.cashBank')}>
      <p className="dash-kpi-value">{formatMoney(sum(rows.map((r) => r.amount)))}</p>
      <ul className="dash-kpi-list">{rows.map((r) => <li key={r.accountId}><span id={`cash-${r.accountId}`}>{r.name}</span>: <Opens also={`cash-${r.accountId}`} href={ledger(r.accountId)}>{formatMoney(r.amount)}</Opens></li>)}</ul>
    </Card>
  );
}

const HEADS = ['igst', 'cgst', 'sgst', 'cess'] as const;

/** This month's GSTR-3B table 6.1: what's left to pay in cash, and the credit carried. */
function GstFigure({ month }: { month: Span }) {
  const q = useApiQuery(getGstr3b, { month: month.label });
  const r = q.data?.t61;
  // With no earlier 3B marked filed nothing is brought forward, and a bare 0 would not say why (RAD-278 D-043).
  const filed = useApiList(listGstFilings, { filter: { return: 'gstr3b' } });
  const noneFiled = !filed.isPending && filed.error === null && !filed.items.some((f) => !f.undone && f.month < month.label);
  return (
    <Card tint={3} label={t('dash.gstDue', { month: monthName(month) })}>
      {q.error !== null ? <Failed /> : r === undefined ? null : (
        <>
          <p className="dash-kpi-value"><Opens href={`/accounts/gst/gstr3b?month=${month.label}`}>{formatMoney(sum(HEADS.map((h) => r.cash[h])))}</Opens></p>
          <p className="dash-kpi-note">{t('dash.gstCarried', { amount: formatMoney(sum(HEADS.map((h) => r.carried[h]))) })}</p>
          {noneFiled && dec(sum(HEADS.map((h) => r.carried[h]))).isZero()
            ? <p className="dash-kpi-note">{t('dash.gstNoneFiled')} <Link href="/accounts/gst/filings">{t('dash.gstOpen')}</Link></p> : null}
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

export default function AccountsDashboardPage() {
  const { permissions } = useMe();
  const has = (key: string) => permissions.includes(key);
  const today = indiaDate(new Date());
  const months = lastMonths(today);
  const month = months.at(-1)!;
  const reports = has('reports:read');
  const money = reports && has('money_accounts:read');
  const gst = has('gst:returns');
  return (
    <div className="dash">
      <div>
        <h1>{t('dash.title')}</h1>
        <Tabs />
        <p className="dash-lede">{dated(t('dash.lede', { date: formatDate(today) }))}</p>
      </div>
      {!reports && !gst ? <p>{t('dash.nothing')}</p> : (
        <>
          <section aria-label={t('dash.figures')} className="dash-kpis">
            {reports ? <BooksFigures months={months} /> : null}
            {money ? <CashBank /> : null}
            {gst ? <GstFigure month={month} /> : null}
          </section>
          <section aria-label={t('dash.charts')} className="dash-charts">
            {reports ? <BooksCharts months={months} /> : null}
            {gst ? <GstChart month={month} /> : null}
          </section>
        </>
      )}
    </div>
  );
}
