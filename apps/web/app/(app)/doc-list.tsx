'use client';
// A document list: heading, intro, the Show buttons, a New link for those who may write, and the paged table.
// The page keeps the `show` state and the useApiList call, so each contract's filter stays typed.
import Link from 'next/link';
import { useRef, useState, type ReactNode, type Ref } from 'react';
import { t } from '../../lib/i18n/index.ts';
import { useMe } from '../../components/shell/session-provider.tsx';
import { PageHead } from '../../components/ui/page/page-head.tsx';
import { DataTable, type Column } from '../../components/ui/table/data-table.tsx';
import { ListFilter, type ListFilterValue } from '../../components/ui/table/list-filter.tsx';
import { ChoiceButtons } from './admin/shared.tsx';

export function DocList<T extends { id: string }, V extends string, S extends V>({ title, intro, children, label, show, onShow, all, statuses,
  name, more = [], tools, add, actions, list, columns, empty, counts, onFilter, searchLabel, dates, narrowed = false, onUnnarrow, heading, views }: {
  title: string; intro: string; children?: ReactNode; label: string;
  show: V | 'all'; onShow: (show: V | 'all') => void; all: string; statuses: readonly S[]; name: (s: S) => string;
  more?: readonly { value: V; label: string }[]; tools?: ReactNode;
  add?: { may: string; href: string; label: string } | undefined;
  /** Plain buttons in the header, left of the main one. */
  actions?: ReactNode; list: Parameters<typeof DataTable<T>>[0]['list'];
  columns: readonly Column<T>[]; empty: string;
  /** How many records each status holds, when the page has them: they show on the tabs ("Sent 4"). */
  counts?: Readonly<Record<string, number | undefined>> | undefined;
  /** Given, the list has a search box and a date range above it (RAD-208): the page puts what they send in its list's filter. */
  onFilter?: (value: ListFilterValue) => void;
  /** True while a filter of the page's own (`tools`) is on; `onUnnarrow` puts it back, for "Clear filters". */
  narrowed?: boolean;
  onUnnarrow?: () => void;
  /** What that search box finds, where it isn't a number or a party. */
  searchLabel?: string;
  /** The date range the page filters by, from its address (RAD-262). */
  dates?: ListFilterValue['dates'];
  /** A List/Board switch: by the title at every width, where `actions` drop under the list on a phone. */
  views?: ReactNode;
  /** For a page that moves focus to its heading. */
  heading?: Ref<HTMLHeadingElement>;
}) {
  const { permissions } = useMe();
  const [asked, setFiltered] = useState(false);
  const filtered = asked || dates !== undefined;
  const addLink = add !== undefined && permissions.includes(add.may)
    ? <Link className="kit-button kit-button-primary" href={add.href}>{add.label}</Link> : null;
  const clearSearch = useRef<() => void>(null);
  // Found nothing under a search or a filter: said so, with the way back. A list that is truly empty offers New.
  const matching = filtered || narrowed;
  const none = matching ? t('kit.filter.noneOf', { what: title.toLowerCase() }) : '';
  const clearAll = <button type="button" className="kit-button" onClick={() => { onUnnarrow?.(); clearSearch.current?.(); }}>{t('kit.filter.clearAll')}</button>;
  const n = (s: string): number | undefined => (counts === undefined ? undefined : (counts[s] ?? 0));
  return (
    <>
      <PageHead title={title} intro={intro} heading={heading}
        actions={<>{views}{actions === undefined ? null : <div className="kit-wide-only">{actions}</div>}{addLink}</>} />
      {children}
      <ChoiceButtons<V | 'all'> label={label} value={show} onChange={onShow}
          options={[
            { value: 'all', label: all, ...(counts === undefined ? {} : { count: statuses.reduce((sum, s) => sum + (counts[s] ?? 0), 0) }) },
            ...statuses.map((s) => ({ value: s, label: name(s), ...(n(s) === undefined ? {} : { count: n(s)! }) })), ...more]} />
      {/* Said aloud when a search finds nothing: the empty state alone is silent. */}
      <p role="status" className="visually-hidden">{!list.isPending && list.items.length === 0 ? none : ''}</p>
      {/* The server's search is the one filter box on a list that has it (RAD-208). */}
      <DataTable main filtersOn={filtered || narrowed} caption={title} view={{ value: show, name: show === 'all' ? all : (more.find((m) => m.value === show)?.label ?? name(show as S)), apply: (v) => onShow(v as V | 'all') }} columns={columns} rowKey={(r) => r.id} list={list} empty={matching ? none : empty} action={matching ? clearAll : addLink}
        rowFilter={onFilter === undefined}
        // "8 of 24 shown" only where the counts say how many there are: not under a search or a filter of the page's own.
        inAll={filtered || narrowed || counts === undefined || more.some((m) => m.value === show) ? undefined
          : show === 'all' ? statuses.reduce((sum, s) => sum + (counts[s] ?? 0), 0) : n(show)}
        tools={onFilter === undefined && tools === undefined ? undefined : <>
          {onFilter === undefined ? null : <ListFilter clearRef={clearSearch} searchLabel={searchLabel} dates={dates} onChange={(v) => { setFiltered(Object.keys(v).length > 0); onFilter(v); }} />}
          {tools}
        </>} />
      {/* On a phone the header keeps to the title and the main button; the rest sit under the list. */}
      {actions === undefined ? null : <div className="kit-narrow-only">{actions}</div>}
    </>
  );
}
