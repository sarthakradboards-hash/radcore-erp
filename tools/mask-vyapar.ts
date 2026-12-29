// Masks a real Vyapar export on the owner's own machine (RAD-170; ADR-009 §14, D-16): only its output may be shared.
//
//   npm run mask:vyapar -- <output folder> <export.csv|.xlsx> [more exports…]
//
// Give every export in one run: the same value gets the same replacement in every file of a run, so totals and links
// still tie. The replacements come from a key made for the run and kept nowhere, so they can't be worked back.
// A column the tool doesn't know is masked, never copied, and lines above the heading row are dropped. A workbook with
// more than one sheet is refused. Nothing from a file is ever printed: files and columns are named by number.
import { createHmac, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PARTY_KINDS } from '@radcore/lib-accounts/contract';
import { GST_STATES, gstinCheckChar, isGstin, isPan, normaliseEmail, normalisePhone } from '@radcore/lib-common';
import { ImportFileError, parseAmountCell, parseDateCell, readTable, type Table } from '@radcore/lib-platform';
import readXlsxFile from 'read-excel-file/node';

const yesNo = (cell: string) => /^(yes|no)$/i.test(cell);
// An amount never starts with a spare 0; a landline written without its dash does.
const amount = (cell: string) => !/^0[0-9]/.test(cell) && parseAmountCell(cell.replace(/%$/, '')) !== undefined;
const date = (cell: string) => parseDateCell(cell) !== undefined;
const STATES = new Set(['96', ...Object.entries(GST_STATES).flat().map((s) => s.toLowerCase())]);
// GSTN's unit quantity codes: any three letters would let a short name through.
const UNITS = new Set(('BAG BAL BDL BKL BOU BOX BTL BUN CAN CBM CCM CMS CTN DOZ DRM GGK GMS GRS GYD KGS KLR KME LTR MLT MTR MTS NOS OTH PAC PCS '
  + 'PRS QTL ROL SET SQF SQM SQY TBS TGM THD TON TUB UGS UNT YDS').split(' '));

type Kind = ((cell: string) => boolean) | 'phone' | 'pin' | 'mask' | 'codes' | 'chassis';
const columns = (kind: Kind, names: string) => names.split('|').map((n) => [n, kind] as const);
// The headings the tool knows, lower-cased: the import sheets' own, and likely spellings of Vyapar's. A column of a
// checking kind is copied only where the cell has that shape; everything else is masked.
export const COLUMNS = new Map<string, Kind>([
  ...columns('mask', 'name|party name|gstin|pan|email|email id|address|address 1|address 2|city|category|description|narration'),
  ...columns('phone', 'phone|phone no|phone no.'),
  ...columns('pin', 'pin'),
  ...columns(amount, 'credit limit|credit days|purchase price|sale price|value|quantity|gst rate|debit|credit|amount'),
  ...columns(amount, 'total amount|balance|balance due|received|paid|taxable value|tax'),
  ...columns(date, 'date|due date'),
  ...columns((c) => c.split(',').every((p) => (PARTY_KINDS as readonly string[]).includes(p.trim().toLowerCase())), 'type'),
  ...columns(yesNo, 'composition|serialised'),
  // Yes or No on an items sheet; on a stock sheet, the chassis numbers.
  ...columns('chassis', 'chassis'),
  ...columns((c) => STATES.has(c.toLowerCase()), 'state'),
  ...columns((c) => /^[0-9]{4,8}$/.test(c), 'hsn'),
  ...columns((c) => UNITS.has(c.toUpperCase()), 'unit'),
  // Codes are masked too: any can hold a name or a number, and a serial or chassis number can find its owner.
  ...columns('codes', 'sku|place|barcode|serials|invoice no'),
  // An account's code. A name can hold a person's or a lender's, so it's masked like any name.
  ...columns((c) => /^[0-9]{3,8}$/.test(c), 'account'),
]);
// How far down the heading row may sit, as the import engine's (GL-053).
const HEADER_WITHIN = 20;

/** Replacements for one run: each value's is the same everywhere. */
function replacer(key: Buffer) {
  const hex = (kind: string, value: string) => createHmac('sha256', key).update(`${kind}:${value}`).digest('hex');
  const digits = (h: string, n: number) => String(BigInt(`0x${h.slice(0, 24)}`) % 10n ** BigInt(n)).padStart(n, '0');
  const letter = (h: string, i: number) => String.fromCharCode(65 + (Number.parseInt(h.slice(i * 2, i * 2 + 2), 16) % 26));
  // One token however it's cased, and however many spaces sit between words. Codes have theirs stripped first.
  // Letters only (0 to 9 written as g to p): with digits, a token could read as a real phone number (CI on #787).
  const token = (value: string) => `M-${hex('text', value.trim().replace(/\s+/g, ' ').toUpperCase()).slice(0, 12)
    .replace(/[0-9]/g, (d) => 'ghijklmnop'.charAt(Number(d)))}`;
  // Each part of a list, so there are as many as there were. A chassis number's key drops hyphens too.
  const tokens = (cell: string, drop: RegExp) => cell.split(/([;,])/)
    .map((p, i) => (i % 2 === 1 || p.trim() === '' ? p : token(p.replace(drop, '')))).join('');
  // The holder's kind (the fourth letter) stays, since a party's tax rules read it.
  const pan = (value: string) => {
    const h = hex('pan', value);
    return `${letter(h, 0)}${letter(h, 1)}${letter(h, 2)}${value.charAt(3)}${letter(h, 3)}${digits(h.slice(8), 4)}${letter(h, 4)}`;
  };
  // The state stays (it decides the tax), and the PAN inside is the masked PAN column's.
  const gstin = (value: string) => {
    const first14 = `${value.slice(0, 2)}${pan(value.slice(2, 12))}${value.charAt(12)}Z`;
    return first14 + gstinCheckChar(first14);
  };
  // shortcut: every phone becomes an Indian mobile, foreign ones too; keep the country code if a real file needs it.
  const phone = (value: string) => `+9198${digits(hex('phone', value), 8)}`;

  return (value: string, kind: Kind): string => {
    if (kind === 'codes') return tokens(value, /\s/g);
    if (kind === 'chassis') return yesNo(value) ? value : tokens(value, /[\s-]/g);
    const upper = value.toUpperCase();
    if (isGstin(upper)) return gstin(upper);
    if (isPan(upper)) return pan(upper);
    // A bare mobile number is one in whatever column it sits.
    const mobile = /^(\+?91[ -]?|0)?[6-9][0-9]{4}[ -]?[0-9]{5}$/.test(value);
    if (mobile || kind === 'phone') {
      const e164 = normalisePhone(value);
      return e164 === undefined ? token(value) : phone(e164);
    }
    if (typeof kind === 'function' && kind(value)) return value;
    if (kind === 'pin' && /^[1-9][0-9]{5}$/.test(value)) return `5${digits(hex('pin', value), 5)}`;
    if (/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(value)) return `m${hex('email', normaliseEmail(value)).slice(0, 12)}@example.com`;
    return token(value);
  };
}

type Masked = { header: string[]; rows: string[][]; unknown: number[] };

/** One file's table, masked from its heading row down; undefined when no row in its first 20 names two known columns. */
function maskTable(t: Table, mask: ReturnType<typeof replacer>): Masked | undefined {
  const records = [t.header, ...t.rows];
  const known = records.slice(0, HEADER_WITHIN).map((r) => r.filter((c) => COLUMNS.has(c.trim().toLowerCase())).length);
  const at = known.indexOf(Math.max(...known));
  const headings = records[at];
  if (headings === undefined || (known[at] ?? 0) < 2) return undefined;
  const rows = records.slice(at + 1);
  const width = rows.reduce((w, r) => Math.max(w, r.length), headings.length);
  const names = Array.from({ length: width }, (_, i) => (headings[i] ?? '').trim());
  const kinds = names.map((n) => COLUMNS.get(n.toLowerCase()));
  return {
    header: names.map((n, i) => (kinds[i] === undefined ? `Column ${String(i + 1)}` : n)),
    rows: rows.map((r) => kinds.map((kind, i) => {
      const value = (r[i] ?? '').trim();
      return value === '' ? '' : mask(value, kind ?? 'mask');
    })),
    unknown: kinds.flatMap((kind, i) => (kind === undefined && rows.some((r) => (r[i] ?? '').trim() !== '') ? [i + 1] : [])),
  };
}

// Not the exports' writer: that one puts an apostrophe before "-1,250.00". Every cell here is our own replacement or
// passed its column's check, so none is a formula.
const csv = ({ header, rows }: Masked): string => [header, ...rows]
  .map((r) => r.map((c) => (/[",\r\n]/.test(c) ? `"${c.replaceAll('"', '""')}"` : c)).join(',')).join('\n');

/** How many sheets a workbook holds; a CSV is one. */
async function sheets(bytes: Buffer): Promise<number> {
  return bytes.subarray(0, 2).toString('latin1') === 'PK' ? (await readXlsxFile(bytes)).length : 1;
}

/** Masks every file, then writes them all as masked-1.csv and so on, or writes none. Answers the exit code. */
export async function maskVyapar(args: readonly string[], log: (line: string) => void): Promise<number> {
  const [out, ...inputs] = args;
  if (out === undefined || inputs.length === 0) {
    log('Usage: npm run mask:vyapar -- <output folder> <export.csv|.xlsx> [more exports…]');
    return 1;
  }
  const mask = replacer(randomBytes(32));
  let where = '';
  try {
    const done: Masked[] = [];
    for (const [i, path] of inputs.entries()) {
      where = `file ${String(i + 1)}`;
      const bytes = await readFile(path);
      // Read through the importer first, which holds a workbook to its size limits.
      const table = await readTable(bytes);
      const count = await sheets(bytes);
      if (count > 1) {
        log(`${where} has ${String(count)} sheets: save each as its own file`);
        return 1;
      }
      const masked = maskTable(table, mask);
      if (masked === undefined) {
        log(`${where}: no heading row found. In its first ${String(HEADER_WITHIN)} rows, name at least two columns from: ${[...COLUMNS.keys()].join(', ')}`);
        return 1;
      }
      done.push(masked);
    }
    where = 'the output folder';
    await mkdir(out, { recursive: true });
    for (const [i, masked] of done.entries()) {
      // 'wx' refuses a file that's there already.
      await writeFile(join(out, `masked-${String(i + 1)}.csv`), csv(masked), { flag: 'wx' });
      if (masked.unknown.length > 0) {
        log(`file ${String(i + 1)}: columns ${masked.unknown.join(', ')} aren’t ones the tool knows, so every cell in them is masked`);
      }
      log(`file ${String(i + 1)}: ${String(masked.rows.length)} rows written to masked-${String(i + 1)}.csv`);
    }
    return 0;
  } catch (e) {
    // Only the importer's own sentences are repeated: any other error's message can quote a path or a cell.
    const errno = (e as { code?: unknown }).code;
    const why = e instanceof ImportFileError ? e.message
      : errno === 'EEXIST' ? 'it has a masked file already: give an empty folder' : 'it couldn’t be read or written';
    log(`${where}: ${why}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await maskVyapar(process.argv.slice(2), (line) => console.log(line));
