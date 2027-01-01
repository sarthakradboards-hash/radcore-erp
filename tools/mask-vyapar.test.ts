// RAD-170 (ADR-009 §14): tools/mask-vyapar, on made-up sheets only (the repo is public). What the output and the
// console hold must never include a value from the input that names someone, and a masked sheet must still pass
// RadCore's own format checks and keep its totals and links.
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gstinCheckChar, isGstin, isPan, normalisePhone, skuString } from '@radcore/lib-common';
import { readTable } from '@radcore/lib-platform';
import { describe, expect, it } from 'vitest';
import writeXlsxFile from 'write-excel-file/node';
import { COLUMNS, maskVyapar } from './mask-vyapar.ts';

const gstinOf = (first14: string) => first14 + gstinCheckChar(first14);
const GSTIN = gstinOf('29ABCPK1234F1Z');
const PARTIES = [
  'Secretco Traders,GSTIN 29ABCPK1234F1Z5,,,,,,,,,,,,',
  'Name,Type,GSTIN,PAN,State,Composition,Phone,Email,Address 1,Address 2,City,PIN,Credit Days,Credit Limit',
  `Ravi Kumar,"Customer, Supplier",${GSTIN},ABCPK1234F,29,No,98765 43210,ravi@secret.in,12 MG Road,,Hubli,580020,30,"1,25,000.50"`,
  'Meena Stores,Dealer,,,Karnataka,,+91 98765 43210,,12 MG Road,,Hubli,580020,,',
].join('\n');
const LEDGER = [
  'Date,Party Name,Amount,Ravi Kumar paid,Description',
  '07/11/2026,Ravi Kumar,"2,000",Ravi Kumar,cash from Ravi Kumar 9876543210',
  '08/11/2026,Meena Stores,9876543210,ABCPK1234F,Ravi Kumar',
].join('\n');
const SECRETS = ['Secretco', 'Ravi', 'Kumar', 'Meena', '98765 43210', '9876543210', 'secret.in', 'MG Road', 'Hubli', '580020', GSTIN, 'ABCPK1234F'];

async function run(files: Record<string, string | Uint8Array>) {
  const dir = mkdtempSync(join(tmpdir(), 'mask-'));
  const paths = Object.entries(files).map(([name, text]) => {
    writeFileSync(join(dir, name), text);
    return join(dir, name);
  });
  const out = join(dir, 'out');
  const lines: string[] = [];
  const code = await maskVyapar([out, ...paths], (line) => lines.push(line));
  const written = code === 0 ? readdirSync(out).toSorted().map((f) => readFileSync(join(out, f))) : [];
  const tables = await Promise.all(written.map((b) => readTable(b)));
  return { code, console: lines.join('\n'), text: written.join('\n'), tables, out, paths };
}

describe('mask-vyapar', () => {
  it('leaves no name, phone, email, GSTIN, PAN, address or narration in the output or the console', async () => {
    const r = await run({ 'Ravi Kumar parties.csv': PARTIES, 'ledger.csv': LEDGER });
    expect([r.console, r.code]).toEqual([expect.any(String), 0]);
    for (const secret of SECRETS) {
      expect(r.text).not.toContain(secret);
      expect(r.console).not.toContain(secret);
    }
  });

  it('keeps links and totals, and its GSTINs, PANs and phones pass RadCore’s checks', async () => {
    const { tables: [parties, ledger] } = await run({ 'p.csv': PARTIES, 'l.csv': LEDGER });
    const [ravi, meena] = parties?.rows ?? [];
    const [name, type, gstin, pan, state, composition, phone, email, address] = ravi ?? [];
    expect(isGstin(gstin ?? '')).toBe(true);
    expect(isPan(pan ?? '')).toBe(true);
    expect([gstin?.slice(0, 2), gstin?.slice(2, 12)]).toEqual(['29', pan]);
    expect(normalisePhone(phone ?? '')).toBe(phone);
    expect(email).toMatch(/^[^@]+@example\.com$/);
    expect([type, state, composition, ravi?.[12], ravi?.[13]]).toEqual(['Customer, Supplier', '29', 'No', '30', '1,25,000.50']);
    // The same phone, address and name, however written and in whichever file.
    expect(meena?.[6]).toBe(phone);
    expect(meena?.[8]).toBe(address);
    expect(ledger?.rows.map((row) => row[1])).toEqual([name, meena?.[0]]);
    expect(ledger?.rows[0]?.slice(0, 1)).toEqual(['07/11/2026']);
    expect(ledger?.rows[0]?.[2]).toBe('2,000');
    expect(ledger?.rows[1]?.[3]).toBe(pan);
  });

  it('masks a column it doesn’t know, heading and all, and says which by number', async () => {
    const r = await run({ 'l.csv': LEDGER });
    expect(r.tables[0]?.header).toEqual(['Date', 'Party Name', 'Amount', 'Column 4', 'Description']);
    expect(r.console).toContain('file 1: columns 4 aren’t ones the tool knows');
  });

  it('gives phones libphonenumber accepts, for many different inputs', async () => {
    const rows = Array.from({ length: 500 }, (_, i) => `n${String(i)},${String(9_000_000_000 + i)}`);
    const r = await run({ 'p.csv': ['Name,Phone', ...rows].join('\n') });
    const phones = r.tables[0]?.rows.map((row) => row[1] ?? '') ?? [];
    expect(phones.filter((p) => normalisePhone(p) !== p)).toEqual([]);
    expect(new Set(phones).size).toBe(500);
  });

  it('gives tokens with no digit in them, so none can ever read as a phone number', async () => {
    const rows = Array.from({ length: 100 }, (_, i) => `n${String(i)},x`);
    const r = await run({ 'p.csv': ['Name,Narration', ...rows].join('\n') });
    const tokens = r.tables[0]?.rows.map((row) => row[0] ?? '') ?? [];
    expect(tokens.filter((x) => !/^M-[a-p]{12}$/.test(x))).toEqual([]);
    expect(new Set(tokens).size).toBe(100);
  });

  it('keeps an invalid GSTIN, phone or amount invalid, without copying it', async () => {
    const r = await run({ 'p.csv': 'Name,GSTIN,Phone,Credit Limit\nA,29BADGSTIN,12,about 5000' });
    const [, gstin, phone, limit] = r.tables[0]?.rows[0] ?? [];
    expect([isGstin(gstin ?? ''), normalisePhone(phone ?? '')]).toEqual([false, undefined]);
    expect(r.text).not.toMatch(/BADGSTIN|about/);
    expect(limit).not.toBe('');
  });

  it('reads an .xlsx export too', async () => {
    const book = join(mkdtempSync(join(tmpdir(), 'mask-')), 'b.xlsx');
    await writeXlsxFile([{ sheet: 'Parties', data: [[{ value: 'Name' }, { value: 'Phone' }], [{ value: 'Ravi Kumar' }, { value: '9876543210' }]] }]).toFile(book);
    const r = await run({ 'b.xlsx': readFileSync(book) });
    expect(r.code).toBe(0);
    expect(r.text).not.toMatch(/Ravi|9876543210/);
  });

  it('writes nothing, and repeats nothing from the file, when one can’t be masked', async () => {
    const r = await run({ 'good.csv': LEDGER, 'Ravi Kumar.csv': 'Ravi Kumar,9876543210\nMeena,"unclosed' });
    expect(r.code).toBe(1);
    expect(r.console).not.toMatch(/Ravi|Meena|9876543210/);
    expect(r.console).toContain('file 2');
    expect(() => readdirSync(r.out)).toThrow();
  });

  it('refuses a file with no heading row it knows, and one that isn’t there', async () => {
    expect((await run({ 'x.csv': 'Ravi Kumar,9876543210' })).console).toContain('no heading row');
    const lines: string[] = [];
    expect(await maskVyapar(['out', 'Ravi Kumar.csv'], (l) => lines.push(l))).toBe(1);
    expect(lines.join()).not.toContain('Ravi');
  });

  it('lets no phone, PAN, GSTIN, email or name through any column, alone or in a list', async () => {
    const secrets = ['9876543210', '08362345678', '0836-2345678', 'ABCPK1234F', GSTIN, 'ravi@secret.in', 'Rameshji', 'Ram'];
    const headings = [...COLUMNS.keys(), 'Something Else'];
    const cells = secrets.flatMap((v) => [v, `SR1001, ${v}`, `X1;${v}`]);
    const sheet = [headings, ...cells.map((c) => headings.map(() => c))].map((r) => r.map((c) => `"${c}"`).join(',')).join('\n');
    const r = await run({ 'all.csv': sheet });
    expect(r.code).toBe(0);
    const copied = r.tables[0]?.rows.flat() ?? [];
    expect(copied.filter((c) => secrets.some((v) => c.includes(v)))).toEqual([]);
  });

  it('gives a serial or chassis number one token in every file, keeping lists and uniqueness', async () => {
    const r = await run({
      'stock.csv': 'SKU,Serials,Chassis\nsc-1,SN1; SN2;sn 3,MD2-A100;MD2A101;MD2A102',
      'sold.csv': 'SKU,Serials,Chassis\nSC-1,SN2,MD2 A100',
    });
    const [sku, serials, chassis] = r.tables[0]?.rows[0] ?? [];
    const sold = r.tables[1]?.rows[0] ?? [];
    const [sn, ch] = [serials?.split(';') ?? [], chassis?.split(';') ?? []];
    expect([sn.length, new Set(sn).size, ch.length, new Set(ch).size]).toEqual([3, 3, 3, 3]);
    expect(sold).toEqual([sku, sn[1]?.trim(), ch[0]]);
    // RadCore's own checks: an SKU's characters, and a serial or chassis number of printable ASCII up to 40.
    expect(skuString().safeParse(sku).success).toBe(true);
    for (const n of [...sn, ...ch]) expect(n.trim()).toMatch(/^[ -~]{1,40}$/);
    expect(r.text).not.toMatch(/SN[123]|MD2|sc-1/i);
  });

  it('copies a negative or grouped amount exactly', async () => {
    const r = await run({ 'b.csv': 'Account,Debit,Balance\n1000,"-1,250.00","(2,50,000.50)"' });
    expect(r.tables[0]?.rows[0]).toEqual(['1000', '-1,250.00', '(2,50,000.50)']);
  });

  it('refuses a workbook with more than one sheet, without naming them', async () => {
    const book = join(mkdtempSync(join(tmpdir(), 'mask-')), 'b.xlsx');
    const data = [[{ value: 'Name' }, { value: 'Phone' }], [{ value: 'A' }, { value: '1' }]];
    await writeXlsxFile([{ sheet: 'Ravi Kumar', data }, { sheet: 'Meena', data }]).toFile(book);
    const r = await run({ 'b.xlsx': readFileSync(book) });
    expect(r.code).toBe(1);
    expect(r.console).toContain('file 1 has 2 sheets');
    expect(r.console).not.toMatch(/Ravi|Meena/);
  });

  it('tells apart names that differ by a space, and joins ones that differ only in repeated or outer spaces and case', async () => {
    const r = await run({ 'p.csv': 'Name,Phone\nA K Motors,\nAK Motors,\n  a  k MOTORS ,' });
    const [spaced, joined, loose] = r.tables[0]?.rows.map((row) => row[0]) ?? [];
    expect(joined).not.toBe(spaced);
    expect(loose).toBe(spaced);
  });

  it('never writes over a file', async () => {
    const r = await run({ 'l.csv': LEDGER });
    expect(await maskVyapar([r.out, ...r.paths], () => undefined)).toBe(1);
  });
});
