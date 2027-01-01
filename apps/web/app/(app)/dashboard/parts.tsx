'use client';
// What the dashboards share (RAD-211, from RAD-176's page): the card, the failed-card note, the month list and the tabs
// between the dashboards, each offered only to a role that may open it.
import { PageState } from '../../../components/ui/page-state.tsx';
import { addDays, formatMoney, period, type Span } from '@radcore/lib-common';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Children, createContext, useContext, useId, type ReactNode } from 'react';
import { useMe } from '../../../components/shell/session-provider.tsx';
import { keepWhole } from '../../../components/ui/table/keep-whole.tsx';
import { t } from '../../../lib/i18n/index.ts';
import type { Tone } from './charts.tsx';

const MONTHS = 6;
const MONTH_NAME = new Intl.DateTimeFormat('en-IN', { month: 'short', timeZone: 'UTC' });
export const monthName = (span: Span) => MONTH_NAME.format(new Date(`${span.start}T00:00:00Z`));

/** The last MONTHS months, oldest first, the current one to today. */
export function lastMonths(today: string): Span[] {
  const out: Span[] = [];
  let m = period(today);
  for (let i = 0; i < MONTHS; i++) {
    out.unshift(i === 0 ? { ...m, end: today } : m);
    m = period(addDays(m.start, -1));
  }
  return out;
}

/** Every calendar month (YYYY-MM) from `from` to `to`: the reads leave out a month with nothing in it, and a chart shows it as zero. */
export function monthsIn(from: string, to: string): string[] {
  const out: string[] = [];
  for (let y = +from.slice(0, 4), m = +from.slice(5, 7); y * 12 + m <= +to.slice(0, 4) * 12 + +to.slice(5, 7); m === 12 ? (y++, m = 1) : m++) out.push(`${y}-${String(m).padStart(2, '0')}`);
  return out;
}

/** A module page's content for a role holding `perm`; a typed link without it says so, rather than failing on every tile. */
export function Gate({ perm, children }: { perm: string; children: ReactNode }) {
  const { permissions } = useMe();
  return permissions.includes(perm) ? <>{children}</> : <div className="dash"><Tabs /><PageState title={t('dash.title')}><p>{t('dash.noAccess')}</p></PageState></div>;
}

/** The id of the label of the card around a figure. */
const LabelId = createContext('');

/** A tile: its label, the figure and a note saying which day or period it is for. */
export function Card({ tint, label, children }: { tint: 0 | Tone; label: string; children: ReactNode }) {
  const id = useId();
  return (
    <div className="dash-card dash-kpi" data-tint={tint}>
      <p id={id} className="dash-kpi-label">{label}</p>
      <LabelId.Provider value={id}>{children}</LabelId.Provider>
    </div>
  );
}

/** A figure that opens the list it adds up to (RAD-262); plain text where there is none, or the person may not read it.
 * The link is named by its card's label, then `also` (an id), then itself; `alone` where its own words say what it is. */
export function Opens({ href, also, alone, children }: { href: string | undefined; also?: string; alone?: boolean; children: ReactNode }) {
  const label = useContext(LabelId);
  const self = useId();
  if (href === undefined) return <>{children}</>;
  return <Link id={self} href={href} aria-labelledby={alone ? undefined : [label, also, self].filter(Boolean).join(' ')}>{children}</Link>;
}

/** Under a sales figure: the invoiced amount, which opens the invoices it adds up, and the credit notes taken off. */
export function Parts({ of, href }: { of: { total: string; credited: string }; href: string }) {
  return <Note><Opens alone href={href}>{t('dash.invoicedAmount', { amount: formatMoney(of.total) })}</Opens> · {t('dash.creditedAmount', { amount: formatMoney(of.credited) })}</Note>;
}

export function Failed() {
  return <p role="alert" className="kit-form-alert">{t('dash.failed')}</p>;
}

/** A figure's note: "for the period" or "as at a day", so no tile leaves it to guess. */
export const Note = ({ children }: { children: ReactNode }) => <p className="dash-kpi-note">{Children.map(children, keepWhole)}</p>;

// Each dashboard and the key that opens it; the owner summary is always there, its tiles checking their own keys.
const TABS = [
  { href: '/dashboard', label: 'dash.tab.owner', perm: null },
  { href: '/dashboard/sales', label: 'dash.tab.sales', perm: 'sales:dashboard' },
  { href: '/dashboard/accounts', label: 'dash.tab.accounts', perm: ['reports:read', 'gst:returns'] },
  { href: '/dashboard/stores', label: 'dash.tab.stores', perm: 'stock:read' },
  { href: '/dashboard/hr', label: 'dash.tab.hr', perm: 'employees:read' },
] as const;

export function Tabs() {
  const { permissions } = useMe();
  const path = usePathname();
  return (
    <nav aria-label={t('dash.tabs')} className="dash-tabs">
      {TABS.filter((x) => x.perm === null || [x.perm].flat().some((k) => permissions.includes(k))).map((x) => (
        <Link key={x.href} href={x.href} aria-current={path === x.href ? 'page' : undefined}>{t(x.label)}</Link>
      ))}
    </nav>
  );
}
