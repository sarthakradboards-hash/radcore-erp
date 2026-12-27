// What a settlement CSV holds, read in the browser before anything is booked (RAD-201): the rows and the totals to the bank and in
// fees, so the person sees whether it's the file they meant. The server still checks every row; this only shows. An Excel file can't
// be read here, so it has no preview.
import { sum } from '@radcore/lib-common';

export type Preview = { rows: number; net: string; fee: string } | null;

/** A line's cells, with "double quoted, commas, inside" kept whole. */
const cells = (line: string): string[] => [...line.matchAll(/("([^"]|"")*"|[^,]*)(,|$)/g)].slice(0, -1).map((m) => m[1]!.replace(/^"|"$/g, '').replaceAll('""', '"').trim());

/** The row count and totals of a CSV with `net` and `fee` columns, or null when it can't be read as one (the server will say why). */
export function previewCsv(text: string): Preview {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
  const head = cells(lines[0] ?? '').map((h) => h.toLowerCase());
  const [net, fee] = [head.indexOf('net'), head.indexOf('fee')];
  if (net === -1 || lines.slice(1).length === 0) return null;
  const rows = lines.slice(1).map(cells);
  // Only plain or grouped (1,23,456.00) positive amounts of at most two decimals: anything the server might read otherwise (₹, brackets, minus, an empty net) shows no totals.
  const amount = (cell: string | undefined, empty: string | null): string | null => {
    const c = (cell ?? '').trim();
    if (c === '') return empty;
    return /^\d+(\.\d{1,2})?$/.test(c) || /^\d{1,3}(,\d{2,3})+(\.\d{1,2})?$/.test(c) ? c.replaceAll(',', '') : null;
  };
  const nets = rows.map((r) => amount(r[net], null));
  const fees = rows.map((r) => amount(fee === -1 ? '' : r[fee], '0'));
  if ([...nets, ...fees].includes(null)) return null;
  return { rows: rows.length, net: sum(nets as string[]).toFixed(2), fee: sum(fees as string[]).toFixed(2) };
}
