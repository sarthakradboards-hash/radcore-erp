'use client';
// The one list table (M1-44, laid out as RAD-220): rows can be ticked, grouped into folding rows and totalled at the foot; pages come from the server over the `{ items, next }` envelope, and so does the order.
// Pass it `useApiList(...)` as `list`. There is no total and no last page to jump to (RC-176); "Show more" works until
// the server says there is no next page, so no list stops at a fixed size (RC-086).
import { readFailure } from '../../../lib/api/read-failure.ts';
import { formatMoney, isMasked, sum, type Masked } from '@radcore/lib-common';
import { rowSortingFeature, tableFeatures, useTable, type ColumnDef, type RowData, type SortingState } from '@tanstack/react-table';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { z } from 'zod';
import '../form/form.css'; // .kit-button
import './table.css';
import { keepWhole } from './keep-whole.tsx';
import { keepRoles } from './table.tsx';
import { t } from '../../../lib/i18n/index.ts';
import { Favourites, type Favourite } from './favourites.tsx';

const features = tableFeatures({ rowSortingFeature });
const SKELETON_ROWS = 5;

/** The colour a status word wears (RAD-207): draft grey, sent blue, accepted green, declined red, expired amber. The word
 * stays in the badge, so colour is never the only signal. A status not named here is grey. */
const TONES = [
  ['ok', /^(accepted|approved|received|paid|done|completed?|delivered|invoiced|active|filed|recorded|reconciled|running)$/],
  ['danger', /^(declined|rejected|cancell?ed|failed|reversed|void|overdue|blocked)$/],
  ['warn', /^(expired|awaiting\w*|pending\w*|held|partial\w*)$/],
  ['info', /^(sent|placed|confirmed|posted|open|submitted|in_progress|ready|issued)$/],
] as const;
const toneOf = (status: string): string => TONES.find(([, re]) => re.test(status))?.[0] ?? 'neutral';
/** Rows that carry a string `status` show it in a badge when the column is the status column. */
const statusOf = (row: unknown): string | undefined => {
  const s = (row as { status?: unknown }).status;
  return typeof s === 'string' ? s : undefined;
};

type ColumnBase<T> = {
  header: string;
  cell: (row: T) => ReactNode;
  /** Right-aligned, for amounts and counts. */
  numeric?: boolean;
  /** Left out of the phone's card rows. */
  minor?: boolean | ((row: T) => boolean);
  /** The cell wears a badge of this tone; the words stay the cell's, so the column can still group. */
  badge?: (row: T) => 'ok' | 'neutral';
  /** Shown after the cell, outside its badge: a second badge stands beside the status, never inside it. */
  beside?: (row: T) => ReactNode;
  /** The row's amount in this column: the foot and each group add them up. */
  total?: (row: T) => string | null | Masked;
};
/** A column. Only one of the list contract's sortable columns (K, from its sortInput) may be marked sortable. */
export type Column<T, K extends string = string> =
  | (ColumnBase<T> & { id: string; sortable?: false })
  | (ColumnBase<T> & { id: K; sortable: true });

/** The order the list is asked for. The screen puts it in the list's params, so a change starts from page one. */
export type Sort<K extends string = string> = { column: K; desc: boolean };

/** A list contract's sort, from its sortInput: `useState<SortOf<typeof listParties>>()`. */
export type SortOf<C extends { readonly input: z.ZodType }> =
  NonNullable<z.input<C['input']> extends { sort?: infer S } ? S : never>;

/** What `useApiList` returns, or the part of it the table reads. */
type ListView<T> = {
  items: readonly T[];
  hasNextPage: boolean;
  fetchNextPage: () => void;
  isFetchingNextPage: boolean;
  isPending: boolean;
  error: Error | null;
  refetch: () => void;
};

type Props<T, K extends string> = {
  caption: string;
  /** The name saved views are kept under in the browser, where the caption holds a person's name. */
  savedAs?: string | undefined;
  columns: readonly Column<T, K>[];
  rowKey: (row: T) => string;
  list: ListView<T>;
  sort?: Sort<K>;
  onSortChange?: (sort: Sort<K>) => void;
  /** Shown when the list has no rows. */
  empty?: string;
  /** What "N shown" counts when it isn't the rows: the records a page holds, where one makes several rows. */
  count?: number;
  /** The main action (a "New quote" link), offered in the empty state. */
  action?: ReactNode;
  /** False where the screen has its own server search bar above the list, so a second box doesn't hide rows the first one found. */
  rowFilter?: boolean;
  /** The screen's search and filters, in the one row of tools above the table (RAD-277). */
  tools?: ReactNode;
  /** How many records the list holds in all, where the server says: the foot then reads "8 of 24 shown". */
  inAll?: number | undefined;
  /** The list is what the page is about: the page's heading names it (no caption shown). */
  main?: boolean;
  /** A filter is on: the phone's Filters button says so, as the filters themselves are folded away there. */
  filtersOn?: boolean;
  /** Drawn in place of the table (the items as picture cards), under the same tools, which so keep what was typed and focus. */
  instead?: ReactNode;
  /** The screen's own Show choice, saved in a favourite with the grouping. */
  view?: { value: string; name: string; apply: (value: string) => void };
  /** Drawn under the table, for a screen that acts on the ticked rows: only those in view, so never one the search box or a
   * closed group hides. `clear` unticks all. */
  withTicked?: (inView: readonly T[], clear: () => void) => ReactNode;
  /** False where ticking rows does nothing: no tick boxes (RAD-278). */
  pick?: boolean;
};

/** What the filter box compares: lower case, and no commas inside a figure, so 1000 finds 1,000 and 1,000 finds 1000. */
export const searchText = (s: string) => s.toLowerCase().replace(/(\d),(?=\d)/g, '$1');

export function DataTable<T extends RowData, K extends string = string>(
  { caption, savedAs = caption, columns, rowKey, list, sort, onSortChange, empty = t('kit.table.empty'), count = list.items.length, action, rowFilter = true, tools, inAll, main = false, filtersOn = false, instead, view, withTicked, pick = true }: Props<T, K>,
) {
  const captionId = useId();
  const region = useRef<HTMLDivElement>(null);
  // Inside a section already named as the table is, the scroller is a group: two regions of one name read as one place twice.
  useEffect(() => {
    const around = region.current?.closest('section[aria-label], section[aria-labelledby]');
    const name = around?.getAttribute('aria-label') ?? document.getElementById(around?.getAttribute('aria-labelledby') ?? '')?.textContent;
    region.current?.setAttribute('role', name === caption ? 'group' : 'region');
  });
  const body = useRef<HTMLTableElement>(null);
  const [filter, setFilter] = useState('');
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [groupId, setGroupId] = useState('');
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [more, setMore] = useState(false);
  const filtering = rowFilter && list.items.length > 5;
  // RAD-208: a box over the rows shown so far, for every list; it hides rows by their text, so no screen wires it. The server's own
  // search and dates stay on the screens whose lists have them. shortcut: rows loaded so far only, as "Show more" loads the rest.
  useEffect(() => {
    // Only while the box is shown: a status tab with few rows drops the box, and a stale filter must not hide them.
    const words = filtering ? searchText(filter).split(/\s+/).filter(Boolean) : [];
    const rows = [...body.current?.querySelectorAll<HTMLTableRowElement>('tr[data-row]') ?? []];
    const misses = rows.filter((row) => !words.every((w) => searchText(row.textContent ?? '').includes(w)));
    for (const row of rows) row.hidden = misses.includes(row) || folded.has(row.dataset['group'] ?? '');
    setHidden(new Set(misses.map((row) => row.dataset['key']!)));
  }, [filtering, filter, list.items, groupId, folded]);
  const defs = useMemo(() => columns.map((c): ColumnDef<typeof features, T> => ({
    id: c.id, header: c.header, accessorFn: () => null, enableSorting: c.sortable === true,
  })), [columns]);
  const sorting: SortingState = sort === undefined ? [] : [{ id: sort.column, desc: sort.desc }];
  const table = useTable({
    features, columns: defs, data: list.items as T[], getRowId: rowKey,
    // A first click orders ascending: TanStack would guess from the cell values, which the server owns here.
    manualSorting: true, enableMultiSort: false, enableSortingRemoval: false, sortDescFirst: false,
    state: { sorting },
    onSortingChange: (change) => {
      const [next] = typeof change === 'function' ? change(sorting) : change;
      // Only a sortable column can be sorted, and the Column type keeps those ids to K.
      if (next !== undefined) onSortChange?.({ column: next.id as K, desc: next.desc });
    },
  });
  const byId = new Map(columns.map((c) => [c.id, c]));
  // A column whose cells are plain words (a party, a date, a status) can group the rows.
  const groupable = columns.filter((c) => c.numeric !== true && list.items.length > 0 && list.items.every((r) => typeof c.cell(r) === 'string'));
  const groupBy = groupable.find((c) => c.id === groupId);
  const folds = instead === undefined && (groupable.length > 0 || view !== undefined);
  const model = table.getRowModel().rows;
  const groups = new Map<string, typeof model>();
  for (const row of model) {
    const name = groupBy === undefined ? '' : String(groupBy.cell(row.original));
    groups.set(name, [...(groups.get(name) ?? []), row]);
  }
  // Totals and ticks count the rows the filter left. shortcut: rows loaded so far only, as "Show more" loads the rest.
  const shown = list.items.filter((r) => !hidden.has(rowKey(r)));
  const ticked = shown.filter((r) => picked.has(rowKey(r)));
  const totals = columns.filter((c) => c.total !== undefined);
  // A masked amount (a cost without cost:read) makes the total masked: never 0.00 or NaN.
  const totalOf = (c: Column<T, K>, rows: readonly T[]) => {
    const amounts = rows.map((r) => c.total!(r)).filter((v) => v !== null);
    // No amounts at all (drafts only) is blank, not ₹0.00.
    if (amounts.length === 0) return '';
    return amounts.some(isMasked) ? t('kit.masked') : formatMoney(sum(amounts.filter((v): v is string => !isMasked(v))));
  };
  // "Select all rows" leaves folded groups alone: it never ticks what can't be seen.
  const open = groupBy === undefined ? shown : shown.filter((r) => !folded.has(String(groupBy.cell(r))));
  const allTicked = open.length > 0 && open.every((r) => picked.has(rowKey(r)));
  const toggle = (set: ReadonlySet<string>, key: string) => {
    const next = new Set(set);
    if (!next.delete(key)) next.add(key);
    return next;
  };

  const bar = tools === undefined && !filtering && !folds ? null : (
      <div className="kit-list-bar" data-open={more ? true : undefined}>
        {filtering ? (
          <label className="kit-table-filter"><span className="visually-hidden">{t('find.table.filter')}</span>
            <input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} aria-describedby={`${captionId}-hint`}
              placeholder={t('find.table.filter')} />
            <small id={`${captionId}-hint`} className="visually-hidden">{t('find.table.filterHint')}</small>
          </label>
        ) : null}
        {tools}
        {/* At phone width everything but the search box opens from this one button. */}
        {folds || tools !== undefined
          ? <button type="button" className="kit-button kit-list-more" aria-expanded={more} onClick={() => setMore(!more)}>{t(filtersOn ? 'kit.table.filtersOn' : 'kit.table.filters')}</button> : null}
        {!folds ? null : (
          <>
            <div className="kit-list-group">
              {/* A label of its own, not one wrapped round: the options' words would join the name ("Type"). */}
              <label htmlFor={`${captionId}-group`}>{t('kit.table.groupBy')}</label>
              <select id={`${captionId}-group`} value={groupBy?.id ?? ''} onChange={(e) => { setGroupId(e.target.value); setFolded(new Set()); }}>
                <option value="">{t('kit.table.groupNone')}</option>
                {groupable.map((c) => <option key={c.id} value={c.id}>{c.header}</option>)}
              </select>
            </div>
            <Favourites name={savedAs} current={{ group: groupBy?.id ?? '', ...(view === undefined ? {} : { view: view.value, viewName: view.name }) }}
              label={(f: Favourite) => [f.viewName, columns.find((c) => c.id === f.group)?.header].filter(Boolean).join(' · ')}
              onApply={(f) => { setGroupId(f.group); setFolded(new Set()); if (f.view !== undefined) view?.apply(f.view); }} />
          </>
        )}
      </div>
  );
  // After every draw, as rows arrive.
  useLayoutEffect(() => { if (region.current !== null) keepRoles(region.current); });
  if (instead !== undefined) return <div className="kit-table">{bar}{instead}</div>;

  return (
    <div className={['kit-table', main && 'kit-table-main', 'kit-table-cards'].filter(Boolean).join(' ')}>
      {bar}
      {filtering && list.items.length > 0 && shown.length === 0 ? <p role="status">{t('find.table.noMatch')}</p> : null}
      {/* Scrolls sideways on a narrow screen; focusable so a keyboard can scroll it too. */}
      <span id={`${captionId}-pick`} hidden>{t('kit.table.pick')}</span>
      <div ref={region} className="kit-table-scroll" role="region" aria-labelledby={captionId} tabIndex={0}>
        <table ref={body}>
          <caption id={captionId} className={main ? 'visually-hidden' : undefined}>{caption}</caption>
          <thead>
            {table.getHeaderGroups().map((group) => (
              <tr key={group.id}>
                {!pick ? null : <th scope="col" className="kit-pick">
                  {shown.length === 0 ? <span className="visually-hidden">{t('kit.table.pick')}</span> : (
                    <label className="kit-pick-all">
                      <input type="checkbox" aria-label={t('kit.table.pickAll')} checked={allTicked}
                        ref={(el) => { if (el !== null) el.indeterminate = !allTicked && ticked.length > 0; }}
                        onChange={() => setPicked(allTicked ? new Set() : new Set([...picked, ...open.map(rowKey)]))} />
                      <span>{t('kit.table.pickAllShort')}</span>
                    </label>
                  )}
                </th>}
                {group.headers.map(({ column }) => {
                  const col = byId.get(column.id);
                  const dir = column.getIsSorted();
                  return (
                    <th key={column.id} scope="col" className={col?.numeric === true ? 'kit-numeric' : undefined}
                      aria-sort={dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : undefined}>
                      {column.getCanSort() ? (
                        <button type="button" className="kit-sort" onClick={column.getToggleSortingHandler()}>
                          {col?.header}<span aria-hidden="true">{dir === 'asc' ? ' ▲' : dir === 'desc' ? ' ▼' : ' ↕'}</span>
                        </button>
                      ) : col?.header === '' ? <span className="visually-hidden">{t('kit.table.actions')}</span> : col?.header}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
            {[...groups].map(([name, rows]) => {
              const left = rows.filter((r) => !hidden.has(r.id));
              return (
              <tbody key={name}>
              {groupBy === undefined || left.length === 0 ? null : (
                <tr className="kit-group"><th colSpan={columns.length + Number(pick)} scope="rowgroup">
                  <button type="button" aria-expanded={!folded.has(name)} onClick={() => setFolded(toggle(folded, name))}>
                    <span aria-hidden="true">{folded.has(name) ? '▸ ' : '▾ '}</span>
                    {name === '' ? t('kit.table.groupBlank') : name} ({left.length})
                    {list.hasNextPage && totals.length > 0 ? ` · ${t('kit.table.totalShown', { count: String(left.length) })}` : ''}
                    {totals.map((c) => ` · ${c.header} ${totalOf(c, left.map((r) => r.original))}`)}
                  </button>
                </th></tr>
              )}
              {rows.map((row) => (
              <tr key={row.id} data-row data-key={row.id} data-group={groupBy === undefined ? undefined : name}>
                {!pick ? null : <td className="kit-pick">
                  {/* Named "Select" and the row's first cell, so no two boxes read alike. */}
                  <input type="checkbox" aria-labelledby={`${captionId}-pick ${captionId}-r${encodeURIComponent(row.id)}`} checked={picked.has(row.id)}
                    onChange={() => setPicked(toggle(picked, row.id))} />
                </td>}
                {columns.map((c) => (
                  <td key={c.id} id={c === columns[0] ? `${captionId}-r${encodeURIComponent(row.id)}` : undefined} className={c.numeric === true ? 'kit-numeric' : undefined}
                    data-col={c.id} data-label={c.header} data-minor={(typeof c.minor === 'function' ? c.minor(row.original) : c.minor) === true ? true : undefined}>
                    {c.id === 'status' && statusOf(row.original) !== undefined
                      ? <span className="kit-badge" data-tone={toneOf(statusOf(row.original)!)}>{c.cell(row.original)}</span>
                      : c.badge !== undefined ? <span className="kit-badge" data-tone={c.badge(row.original)}>{c.cell(row.original)}</span> : keepWhole(c.cell(row.original))}
                    {c.beside?.(row.original)}
                  </td>
                ))}
              </tr>
              ))}
              </tbody>
              );
            })}
            {list.items.length > 0 ? null : (
            <tbody>
            {/* Grey rows hold the table's shape while the first page loads (RAD-208); the words are for speech. */}
            {list.items.length === 0 && list.error === null && list.isPending
              ? Array.from({ length: SKELETON_ROWS }, (_, i) => (
                <tr key={i} className="kit-skeleton-row" aria-hidden={i > 0 ? 'true' : undefined}>
                  {!pick ? null : <td />}
                  {columns.map((c, j) => (
                    <td key={c.id}>{i === 0 && j === 0 ? <span className="visually-hidden">{t('loading')}</span> : null}<span className="kit-skeleton" /></td>
                  ))}
                </tr>))
              : null}
            {list.items.length === 0 && list.error === null && !list.isPending ? (
              <tr><td colSpan={columns.length + Number(pick)}>
                <div className="kit-empty">
                  <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="32" height="32"><path d="M3 7l9-4 9 4v10l-9 4-9-4z M3 7l9 4 9-4 M12 11v10" /></svg>
                  <p>{empty}</p>
                  {action}
                </div>
              </td></tr>
            ) : null}
            </tbody>
            )}
          {totals.length === 0 || shown.length === 0 ? null : (
            <tfoot>
              <tr>
                {!pick ? null : <td />}
                {columns.map((c, i) => (
                  <td key={c.id} className={c.numeric === true ? 'kit-numeric' : undefined} data-label={c.total === undefined ? undefined : c.header}>
                    {c.total !== undefined ? totalOf(c, ticked.length > 0 ? ticked : shown)
                      : i !== 0 ? null : ticked.length > 0 ? t('kit.table.totalPicked')
                        : list.hasNextPage ? t('kit.table.totalShown', { count: String(shown.length) }) : t('kit.table.total')}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {list.error === null ? null : (
        <div role="alert" className="kit-form-alert kit-table-error">
          <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="24" height="24"><path d="M12 3l10 18H2z M12 10v5 M12 18h.01" /></svg>
          <span>{readFailure(list.error).refused ? readFailure(list.error).words
            : `${t('kit.table.error')} ${readFailure(list.error).unreached ? t('kit.table.errorHint') : readFailure(list.error).words}`}</span>{' '}
          {/* It goes away while the list reloads, so focus moves to the table first. */}
          {readFailure(list.error).refused ? null : <button type="button" className="kit-button" onClick={() => { region.current?.focus(); list.refetch(); }}>{t('kit.table.retry')}</button>}
        </div>
      )}
      <div className="kit-table-foot">
        <p role="status">{list.items.length === 0 ? '' : inAll !== undefined && inAll > count ? t('kit.table.shownOf', { count: String(count), total: String(inAll) }) : t('kit.table.shown', { count: String(count) })}
          {ticked.length === 0 ? '' : ` · ${t('kit.table.picked', { count: String(ticked.length) })}`}</p>
        {/* aria-disabled while a page loads, not disabled: a disabled button drops focus to the body (e2e-2 on #468). */}
        {list.hasNextPage ? (
          <button type="button" className="kit-button" onClick={() => { if (!list.isFetchingNextPage) list.fetchNextPage(); }}
            aria-disabled={list.isFetchingNextPage} aria-busy={list.isFetchingNextPage}>{t('kit.table.more')}</button>
        ) : null}
      </div>
      {withTicked?.(open.filter((r) => picked.has(rowKey(r))), () => setPicked(new Set()))}
    </div>
  );
}
