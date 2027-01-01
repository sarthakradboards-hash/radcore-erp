// RAD-120 (RC-152; the architect's ruling): the print engine, through its pool of threads. A document renders on A4
// and on the 80 mm roll with ₹ in Noto Sans; one past 50 pages is refused too_large; a render past its time limit is
// answered server_error and the next one works. Read straight from the PDF: its page sizes, and its fonts' ToUnicode
// maps, which name ₹ (U+20B9) only if it was drawn with the bundled font, since the standard fonts lack it.
import { rmSync, writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { AppError, createPrintPool, PAPERS, readPdf, rowsWithTexts, type PrintBlock, type PrintPool } from '@radcore/lib-platform';
import { afterAll, describe, expect, it } from 'vitest';
import { crashMarker } from './print-crash-thread.ts';

const invoice: PrintBlock[] = [
  { kind: 'heading', text: 'Tax invoice INV/2026-27/0001' },
  { kind: 'pairs', rows: [['GSTIN', '27AAPFU0939F1ZV'], ['Place of supply', '27 Maharashtra']] },
  { kind: 'table', columns: [{ label: 'Item', share: 4 }, { label: 'HSN', share: 2, onThermal: false }, { label: 'Qty', share: 1, align: 'right' },
    { label: 'Amount', share: 2, align: 'right' }], rows: [['Scooter', '87116020', '1', '₹ 80,000.00']] },
  { kind: 'rule' },
  { kind: 'totals', rows: [{ label: 'CGST 2.5%', value: '₹ 2,000.00' }, { label: 'Total', value: '₹ 84,000.00', strong: true }] },
];
const text = (pdf: Uint8Array) => Buffer.from(pdf).toString('latin1');
/** Every page's size, as [width, height], from its MediaBox. */
const pages = (pdf: Uint8Array) => [...text(pdf).matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)].map(([, w, h]) => [Number(w), Number(h)]);
/** Every compressed stream, inflated. */
const streams = (pdf: Uint8Array) => [...text(pdf).matchAll(/stream\r?\n/g)].flatMap((m) => {
  const start = (m.index ?? 0) + m[0].length;
  const body = Buffer.from(pdf).subarray(start, text(pdf).indexOf('endstream', start));
  try {
    return [inflateSync(body).toString('latin1')];
  } catch {
    return [];
  }
});
const failure = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e instanceof AppError ? e.code : String(e)));

describe('the print engine', () => {
  const opened: PrintPool[] = [];
  const pool = (o: Parameters<typeof createPrintPool>[0] = {}) => {
    const p = createPrintPool({ size: 1, ...o });
    opened.push(p);
    return p;
  };
  afterAll(async () => {
    await Promise.all(opened.map((p) => p.close()));
  });

  it('renders an invoice on A4 and on the 80 mm roll, with ₹ drawn in the bundled font', async () => {
    const p = pool();
    const [a4, roll] = [await p.render(invoice, 'a4', 'INV/2026-27/0001'), await p.render(invoice, 'thermal80', 'INV/2026-27/0001')];
    expect(text(a4).startsWith('%PDF-')).toBe(true);
    expect(pages(a4).map(([w = 0, h = 0]) => [Math.round(w), Math.round(h)])).toEqual([[595, 842]]);
    // One page, the roll's width, as tall as its lines.
    const [[width = 0, height = 0] = []] = pages(roll);
    expect([pages(roll).length, Math.round(width), height > 120 && height < 600]).toEqual([1, Math.round(PAPERS.thermal80.width), true]);
    for (const pdf of [a4, roll]) expect(streams(pdf).some((s) => /<20b9>/i.test(s)), 'a ToUnicode entry for ₹').toBe(true);
    // No creation date: a reprint is the same file.
    expect(Buffer.from(await p.render(invoice, 'a4', 'INV/2026-27/0001')).equals(Buffer.from(a4))).toBe(true);
  }, 60_000);

  it('draws Hindi: every assigned Devanagari character has a glyph, regular and bold, on A4 and the roll (RAD-233)', async () => {
    // Modern Hindi's letters and signs, and that the digits ०-९ get a glyph (Hind draws them as 0-9, so this proves a glyph, not the shape): U+0900..0976, less the unassigned (ऩ ऱ ऴ, the Sindhi, Kashmiri and southern letters and Vedic marks are left out: ADR-003 §2).
    const all = [...Array(0x77).keys()].map((i) => String.fromCodePoint(0x900 + i)).filter((c) => /\p{Script=Devanagari}/u.test(c) && !'ऩऱऴऀऄऎऒऺऻॆॊॎॏॕॖॗॱॳॴॵॶ'.includes(c)).join(' '); // spaced: one unbreakable line would run off the page
    const words = 'ईश्वर ऐसा कोई भाई मुंबई नई दिल्ली क्षत्रिय हिन्दी श्री कृष्णा क़ ख़ ग़ ज़ ड़ ढ़ फ़';
    const hindi: PrintBlock[] = [
      { kind: 'heading', text: 'कर चालान श्री कृष्णा Traders' },
      { kind: 'pairs', rows: [['ग्राहक', 'क्षत्रिय हिन्दी स्टोर'], ['पता', '12 गांधी मार्ग, पुणे']] },
      { kind: 'table', columns: [{ label: 'वस्तु', share: 4 }, { label: 'रकम', share: 2, align: 'right' }], rows: [['स्कूटर', '₹ 80,000.00'], { span: 'टिप्पणी: बाकी ₹1,250.50', bold: true }] },
      { kind: 'text', text: all },
      { kind: 'text', text: all, bold: true },
      { kind: 'text', text: words },
      { kind: 'text', text: words, bold: true },
    ];
    for (const paper of ['a4', 'thermal80'] as const) {
      const pdf = await pool().render(hindi, paper, 'हिन्दी');
      // Hind has the nukta letters as base + ़, so compare decomposed. Each ToUnicode entry (a glyph's code points, shaped clusters included); a glyph the font lacks is never mapped.
      const mapped = new Set(streams(pdf).flatMap((s) => [...s.matchAll(/<([0-9a-f ]+)>/gi)].flatMap((m) => (m[1] ?? '').split(' ').map((x) => Number.parseInt(x, 16)))));
      expect([paper, [...`${all}${words}`.normalize('NFD')].filter((c) => !mapped.has(c.codePointAt(0) ?? 0))]).toEqual([paper, []]);
      expect(pages(pdf).length).toBe(1);
    }
  }, 60_000);

  it('draws Kannada: every letter, sign and digit has a glyph, regular and bold, on A4 and the roll (D-091)', async () => {
    // Modern Kannada, U+0C80..0CEF less the historic and rare marks (ಀ ಁ ಄ ಼ ಽ ೄ, the length marks, ೜ ೝ ೞ ೠ..ೣ).
    const all = [...Array(0x70).keys()].map((i) => String.fromCodePoint(0xc80 + i)).filter((c) => /\p{Script=Kannada}/u.test(c) && !'ಀಁ಄಼ಽೄೕೖ೜ೝೞೠೡೢೣ'.includes(c)).join(' ');
    const words = 'ಕರ್ನಾಟಕ ಬೆಂಗಳೂರು ಮೋಟಾರ್ಸ್ ಕೃಷ್ಣ ಶ್ರೀ ಕ್ಷೇತ್ರ ಜ್ಞಾನ ಸ್ಕೂಟರ್ ಕೊಡು ಕೋಟೆ ಕೈ';
    const doc: PrintBlock[] = [{ kind: 'heading', text: words }, { kind: 'text', text: all }, { kind: 'text', text: all, bold: true },
      { kind: 'text', text: words }, { kind: 'text', text: words, bold: true }];
    for (const paper of ['a4', 'thermal80'] as const) {
      const pdf = await pool().render(doc, paper, 'ಕನ್ನಡ');
      // A split vowel sign (ೀ ೇ ೈ ೊ ೋ) is mapped by its parts or whole, so compare decomposed on both sides. A ligature's entry runs its code points together, four hex digits each.
      const mapped = new Set(streams(pdf).flatMap((s) => [...s.matchAll(/<([0-9a-f ]+)>/gi)].flatMap((m) => (m[1]?.match(/[0-9a-f]{4}/gi) ?? [])
        .flatMap((x) => [...String.fromCharCode(Number.parseInt(x, 16)).normalize('NFD')]))));
      expect([paper, [...`${all}${words}`.normalize('NFD')].filter((c) => c !== ' ' && !mapped.has(c))]).toEqual([paper, []]);
      expect(pages(pdf).length).toBe(1);
    }
  }, 60_000);

  it('breaks a long unspaced note between whole letters, never inside a Hindi or Kannada conjunct or vowel sign', () => {
    const lines = (text: string) => {
      const [row] = rowsWithTexts([], [{ afterLine: 0, kind: 'note', text }], () => []);
      return row !== undefined && 'span' in row ? row.span.split('\n') : [];
    };
    expect(lines('x'.repeat(500)).map((s) => s.length)).toEqual([...Array(16).fill(30), 20]);
    const hindi = 'कृष्णाक्षत्रिय'.repeat(40);
    const out = lines(hindi);
    expect([out.join(''), out.length > 1, out.some((l) => /^\p{M}/u.test(l)), out.every((l) => [...new Intl.Segmenter().segment(l)].length <= 30)]).toEqual([hindi, true, false, true]);
    // 45 conjuncts, so a break that counted a virama's half as a letter would land inside one.
    expect(lines('ಕ್ಷೇ'.repeat(45))).toEqual(['ಕ್ಷೇ'.repeat(30), 'ಕ್ಷೇ'.repeat(15)]);
  });

  // e2e-2 on #736: a note of 250 short lines is taller than a page, so its row breaks across pages and none of it is lost.
  it('breaks a text row taller than a page across pages, losing no line', async () => {
    const note = Array.from({ length: 250 }, (_, i) => String.fromCharCode(97 + (i % 26))).join('\n');
    const doc: PrintBlock[] = [{ kind: 'table', columns: [{ label: 'Item', share: 4 }], rows: [['Scooter'], { span: note }] }];
    const pdf = await pool().render(doc, 'a4', 'Note');
    expect(pages(pdf).length, "250 lines of ~12 pt need 4 pages, not one clipped page").toBeGreaterThanOrEqual(4);
    expect(streams(pdf).join('\n').match(/\bT[jJ]\b/g)?.length).toBeGreaterThanOrEqual(250);
  }, 60_000);

  // RAD-239: each page of a long document carries its title (with the number) and "Page i of N", read from the pages' own text, in Hindi too.
  it('puts the document’s title and “Page i of N” on every A4 page, and none on the roll', async () => {
    const note = Array.from({ length: 250 }, (_, i) => String.fromCharCode(97 + (i % 26))).join('\n');
    const doc: PrintBlock[] = [{ kind: 'table', columns: [{ label: 'Item', share: 4 }], rows: [['scooter'], { span: note }] }];
    const pagesText = async (pdf: Uint8Array) => (await readPdf(pdf)).map((lines) => lines.map((l) => l.map((x) => x.text).join(' ')).join(' ').replace(/\s+/g, ' '));
    for (const title of ['INV/26-27/00003', 'INV/26-27/00003 ऐसा']) {
      const a4 = await pagesText(await pool().render(doc, 'a4', title));
      expect(a4.length, 'four pages or more').toBeGreaterThanOrEqual(4);
      a4.forEach((page, i) => expect(page, `page ${i + 1}`).toContain(`${title} · Page ${i + 1} of ${a4.length}`));
    }
    const roll = await pagesText(await pool().render([{ kind: 'table', columns: [{ label: 'Item', share: 4 }], rows: [['scooter']] }], 'thermal80', 'INV/1'));
    expect(roll.join('')).not.toContain('Page');
  }, 90_000);

  // e2e-2 on #752: the footer's wrapper doubled the line pitch (14.4 to 28.8 pt), so a 100-row table ran to 6 pages, not 3.
  it('keeps the line pitch: 100 table rows and a note take three A4 pages', async () => {
    const doc: PrintBlock[] = [{ kind: 'heading', text: 'Tax invoice' }, { kind: 'pairs', rows: [['A', 'b'], ['C', 'd']] },
      { kind: 'table', columns: [{ label: 'Item', share: 4 }, { label: 'Amount', share: 2, align: 'right' }], rows: Array.from({ length: 100 }, (_, i) => [`Scooter ${i}`, '1']) },
      { kind: 'text', text: 'one\ntwo\nthree' }];
    expect((await readPdf(await pool().render(doc, 'a4', 'T'))).length).toBe(3);
  }, 60_000);

  it('refuses a document past 50 pages as too_large', async () => {
    const rows = Array.from({ length: 4000 }, (_, i) => [`Line ${i + 1}`, '87116020', '1', '₹ 1.00']);
    const long: PrintBlock[] = [{ kind: 'table', columns: [{ label: 'Item', share: 4 }, { label: 'HSN', share: 2 }, { label: 'Qty', share: 1 },
      { label: 'Amount', share: 2 }], rows }];
    expect(await failure(pool().render(long, 'a4', 'Long'))).toBe('too_large');
  }, 120_000);

  // The auditor on #317: a thread that throws as it loads (its fonts missing), or goes past its heap, is the job's
  // server_error, never an unhandled 'error' that takes the api down; and the next print starts a thread again.
  it('answers a thread that dies as it loads with server_error, keeps the process up, and renders once it loads again', async () => {
    writeFileSync(crashMarker(), '');
    try {
      const p = pool({ entry: new URL('./print-crash-thread.ts', import.meta.url) });
      const first = await p.render(invoice, 'a4', 'Crash').then(() => null, (e: unknown) => e);
      expect([first instanceof AppError ? first.code : String(first), String(first)]).toEqual(['server_error', expect.stringContaining('the fonts did not load')]);
      rmSync(crashMarker());
      expect(text(await p.render(invoice, 'a4', 'After')).startsWith('%PDF-')).toBe(true);
    } finally {
      rmSync(crashMarker(), { force: true });
    }
  }, 60_000);

  it('answers a thread past its heap with server_error, and the process stays up', async () => {
    // A heap too small to load the PDF library: the thread runs out of memory (ERR_WORKER_OUT_OF_MEMORY) as it starts.
    const p = pool({ heapMb: 4 });
    expect(await failure(p.render(invoice, 'a4', 'Too big'))).toBe('server_error');
  }, 60_000);

  it('refuses a print past 20 waiting as rate_limited, and fails what waits when the pool closes', async () => {
    const p = createPrintPool({ size: 1, renderMs: 30_000, entry: new URL('./print-stall-thread.ts', import.meta.url) });
    // All asked for at once, before the thread is ready to take any: 20 wait, and the next is refused.
    const waiting = Array.from({ length: 20 }, () => failure(p.render(invoice, 'a4', 'stall')));
    expect(await failure(p.render(invoice, 'a4', 'stall'))).toBe('rate_limited');
    await p.close();
    expect(new Set(await Promise.all(waiting))).toEqual(new Set(['server_error']));
  }, 60_000);

  it('answers a render past its time limit with server_error, and renders the next one', async () => {
    // Time counts from the ask, so the next print also waits for its new thread to start: 5 s leaves room under load.
    const p = pool({ renderMs: 5000, entry: new URL('./print-stall-thread.ts', import.meta.url) });
    expect(await failure(p.render(invoice, 'a4', 'stall'))).toBe('server_error');
    expect(text(await p.render(invoice, 'a4', 'After')).startsWith('%PDF-')).toBe(true);
  }, 60_000);
});
