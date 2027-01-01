'use client';
// A table of rows the screen already holds, such as a document's lines (RAD-177): no paging and no sort, so not
// DataTable. It scrolls sideways on a narrow screen as DataTable does, and its caption names it.
import { createContext, useContext, useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { formatMoney } from '@radcore/lib-common';
import './table.css';
import { keepWhole } from './keep-whole.tsx';

export type TableColumn<T> = {
  header: ReactNode;
  cell: (row: T) => ReactNode;
  /** Right-aligned, for amounts and counts. */
  numeric?: boolean;
  /** The cell names its row (`<th scope="row">`). */
  rowHeader?: boolean;
  /** A phone's card leaves this value out when it is nothing ("0", "₹0.00"). */
  quietZero?: boolean;
};

/** The title of the tab a table is shown under: a caption that only repeats it is for screen readers. */
export const TabTitle = createContext<string | null>(null);

/** Turns a stacking table into cards where it has a phone's or a tablet's width, or where its columns don't fit: judged on
 * what they need in this browser with these figures, so no page or breakpoint is named. Both widths are read with the table
 * set one fixed way, so the answer doesn't depend on how it is drawn now and can't flip back and forth. */
function fit(el: HTMLElement) {
  const scroll = el.querySelector<HTMLElement>('.kit-table-scroll')!;
  if (el.clientWidth === 0) return; // not shown; the observer calls again when it is
  // A phone's or a tablet's width needs no measure: cards, left as they are.
  if (el.clientWidth <= 768) { el.classList.add('kit-table-carded'); return; }
  const table = scroll.querySelector('table')!;
  // Measuring takes the cards away for a moment, and what is shorter for it (the page, or a box that scrolls, as in a
  // dialog) moves its reader up: put them back.
  const scrolled: [Element, number][] = [];
  for (let box = el.parentElement; box; box = box.parentElement) if (box.scrollTop > 0) scrolled.push([box, box.scrollTop]);
  // Drawn as cards, the table is a block as wide as its place: that is the room.
  el.classList.add('kit-table-carded');
  const room = table.offsetWidth;
  el.classList.remove('kit-table-carded');
  el.classList.add('kit-table-measuring');
  const need = table.offsetWidth;
  el.classList.remove('kit-table-measuring');
  el.classList.toggle('kit-table-carded', need > room);
  // Only when it moved: writing it anyway would cut short a smooth scroll that is under way.
  for (const [box, top] of scrolled) if (box.scrollTop !== top) box.scrollTop = top;
}

/** Cards are drawn with the table's parts as blocks, and some browsers, Safari above all, then stop telling a screen
 * reader it is a table: say each part's role out loud. */
export function keepRoles(within: HTMLElement) {
  for (const [parts, role] of [['table', 'table'], ['thead, tbody, tfoot', 'rowgroup'], ['tr', 'row'], ['thead th', 'columnheader'],
    ['tbody th, tfoot th', 'rowheader'], ['td', 'cell']] as const) {
    for (const part of within.querySelectorAll(parts)) part.setAttribute('role', role);
  }
  // A card hides some cells but keeps their headings, so a count of what is drawn pairs a value with the wrong one:
  // number the columns, and each cell keeps its own.
  for (const row of within.querySelectorAll('tr')) {
    let column = 1;
    for (const cell of row.cells) {
      cell.setAttribute('aria-colindex', String(column));
      column += cell.colSpan;
    }
  }
}

/** What a row repeats from the one above it, such as its entry's number: drawn only where rows are cards, so that no
 * card stands without it. A table says it once. */
export const cardsOnly = (node: ReactNode) => <span className="kit-cards-only">{node}</span>;

const align = (c: { numeric?: boolean }) => (c.numeric === true ? 'kit-numeric' : undefined);

/** The box round a table that stacks: it measures, and puts the card classes on. Table uses it, and so does a page
 * whose own table needs what Table has no part for, such as an opening-balance row. */
export function StackBox({ stack, children }: { stack?: boolean | undefined; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  // After every draw, as a cell's words may have arrived; and when the width it is given changes.
  useLayoutEffect(() => { if (stack === true) { keepRoles(box.current!); fit(box.current!); } });
  useLayoutEffect(() => {
    if (stack !== true) return undefined;
    const el = box.current!;
    let width = el.clientWidth, frame = 0;
    const watch = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fit(el));
    });
    watch.observe(el);
    return () => { cancelAnimationFrame(frame); watch.disconnect(); };
  }, [stack]);
  return <div ref={box} className={stack === true ? 'kit-table kit-table-stack' : 'kit-table'}>{children}</div>;
}

export function Table<T>({ caption, columns, rows, rowKey, foot, stack }: {
  caption: ReactNode; columns: readonly (TableColumn<T> | false)[]; rows: readonly T[]; rowKey: (row: T) => string;
  /** A `<tfoot>`, for totals. */
  foot?: ReactNode;
  /** Where there is no room each row is a card of named values instead of a table to swipe; the headers must be words. */
  stack?: boolean;
}) {
  const captionId = useId();
  const tab = useContext(TabTitle);
  // "Lines", or "Lines of SO/…" whose number the page's heading already says.
  const said = typeof caption === 'string' && tab !== null && (caption === tab || caption.startsWith(`${tab} of `));
  const cols = columns.filter((c) => c !== false);
  return (
    <StackBox stack={stack}>
      <div className="kit-table-scroll" role="region" aria-labelledby={captionId} tabIndex={0}>
        <table>
          <caption id={captionId} className={said ? 'visually-hidden' : undefined}>{caption}</caption>
          <thead>
            <tr>{cols.map((c, i) => <th key={i} scope="col" className={align(c)}>{c.header}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={rowKey(row)}>
                {cols.map((c, i) => {
                  const label = stack === true && typeof c.header === 'string' ? c.header : undefined;
                  const value = c.cell(row);
                  const zero = c.quietZero === true && (value === '0' || value === formatMoney('0')) ? '' : undefined;
                  return c.rowHeader === true
                    ? <th key={i} scope="row" className={align(c)} data-label={label} data-zero={zero}>{keepWhole(value)}</th>
                    : <td key={i} className={align(c)} data-label={label} data-zero={zero}>{keepWhole(value)}</td>;
                })}
              </tr>
            ))}
          </tbody>
          {foot}
        </table>
      </div>
    </StackBox>
  );
}
