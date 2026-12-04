'use client';
// A table of rows the screen already holds, such as a document's lines (RAD-177): no paging and no sort, so not
// DataTable. It scrolls sideways on a narrow screen as DataTable does, and its caption names it.
import { useId, type ReactNode } from 'react';
import './table.css';

export type TableColumn<T> = {
  header: ReactNode;
  cell: (row: T) => ReactNode;
  /** Right-aligned, for amounts and counts. */
  numeric?: boolean;
  /** The cell names its row (`<th scope="row">`). */
  rowHeader?: boolean;
};

const align = (c: { numeric?: boolean }) => (c.numeric === true ? 'kit-numeric' : undefined);

export function Table<T>({ caption, columns, rows, rowKey, foot }: {
  caption: ReactNode; columns: readonly (TableColumn<T> | false)[]; rows: readonly T[]; rowKey: (row: T) => string;
  /** A `<tfoot>`, for totals. */
  foot?: ReactNode;
}) {
  const captionId = useId();
  const cols = columns.filter((c) => c !== false);
  return (
    <div className="kit-table">
      <div className="kit-table-scroll" role="region" aria-labelledby={captionId} tabIndex={0}>
        <table>
          <caption id={captionId}>{caption}</caption>
          <thead>
            <tr>{cols.map((c, i) => <th key={i} scope="col" className={align(c)}>{c.header}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={rowKey(row)}>
                {cols.map((c, i) => (c.rowHeader === true
                  ? <th key={i} scope="row" className={align(c)}>{c.cell(row)}</th>
                  : <td key={i} className={align(c)}>{c.cell(row)}</td>))}
              </tr>
            ))}
          </tbody>
          {foot}
        </table>
      </div>
    </div>
  );
}
