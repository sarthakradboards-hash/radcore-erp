// A supplier's credit note, booked from the note itself (W12, RAD-191; ADR-011 §10; ADR-006's supplier_credit entry). Route-less:
// lib-service's warranty claim calls it, holding the period first and its own rows after it (§9). The note's number, date and file,
// its lines at its own rates, and the tax it reverses at the rate in force on the note's date, as bills take theirs. Posts
// Dr Creditors (the supplier), Cr Cost of Goods Sold and Cr Input GST at what a bill claimed (all of it, ADR-006), and is a payable
// credit with the supplier (ADR-005 §7a) that accounts applies to bills.
import { purchasingTx, supplierCreditLines, supplierCredits } from '@radcore/db/purchasing';
import { getCompanyProfile, holdPeriod, JOURNAL_SERIES, postEntry } from '@radcore/lib-accounts';
import { dec, type Decimal, type Money, type Quantity } from '@radcore/lib-common';
import { gstRateFor, lineTax, placeOfSupply, totalsOf, type LineTax } from '@radcore/lib-gst';
import { AppError, holdSeries, readyFile, type Ctx } from '@radcore/lib-platform';
import { itemLabels } from '@radcore/lib-stock';
import { eq, inArray } from 'drizzle-orm';
import { at, signed } from './shared.ts';
import { buyingFrom } from './suppliers.ts';

export type CreditNote = { supplierId: string; businessDate: string; noteNumber: string; noteDate: string; fileId: string;
  lines: readonly { itemId: string; qty: Quantity; rate: string }[] };

/** Books the note: answers its id and total. `date_before_source` is the caller's to check against what the note is for. */
export async function postSupplierCredit(ctx: Ctx, note: CreditNote): Promise<{ id: string; total: Money }> {
  await holdPeriod(ctx, note.businessDate);
  const supplier = await buyingFrom(ctx, note.supplierId, { goods: true });
  await readyFile(ctx, 'supplier_credit', note.fileId, { wrongKind: ['fileId'] });
  const { company } = await getCompanyProfile(ctx);
  if (company === null) throw new AppError('company_profile_incomplete', 'Set the company’s GSTIN, address and state to work out the GST');
  const place = placeOfSupply(supplier.stateCode, company.stateCode, null);
  const labels = await itemLabels(ctx, note.lines.map((l) => l.itemId));
  const gone = note.lines.findIndex((l) => !labels.has(l.itemId));
  if (gone >= 0) throw new AppError('unknown_item', 'One of these items doesn’t exist', [{ path: ['lines', gone, 'itemId'], code: 'unknown', message: 'Choose an item' }]);
  // A supplier with no GSTIN, or a composition dealer, charged no GST, so there's none to reverse.
  const charges = supplier.gstin !== null && !supplier.composition;
  const taxed: (LineTax & { gstRate: string; gstRateSource: string })[] = [];
  for (const [n, l] of note.lines.entries()) {
    const found = charges ? await gstRateFor(ctx, labels.get(l.itemId)?.hsn ?? '', note.noteDate).catch(at(['lines', n])) : { rate: '0', source: 'No GST charged' };
    taxed.push({ ...lineTax({ qty: l.qty, rate: l.rate, discountPercent: '0', gstPercent: found.rate }, place.intraState), gstRate: found.rate, gstRateSource: found.source });
  }
  const t = totalsOf(taxed);
  await holdSeries(ctx, [JOURNAL_SERIES]);
  const tx = purchasingTx(ctx);
  const [row] = await tx.insert(supplierCredits).values({ partyId: note.supplierId, businessDate: note.businessDate, noteNumber: note.noteNumber,
    noteDate: note.noteDate, supplierGstin: supplier.gstin, fileId: note.fileId, placeOfSupply: place.state, taxable: t.taxable, cgst: t.cgst, sgst: t.sgst,
    igst: t.igst, roundOff: t.roundOff, total: t.total }).returning({ id: supplierCredits.id });
  if (row === undefined) throw new Error('the credit note was not stored');
  await tx.insert(supplierCreditLines).values(note.lines.map((l, i) => ({ creditId: row.id, lineNo: i + 1, itemId: l.itemId, qty: l.qty, rate: l.rate,
    gstRate: taxed[i]?.gstRate ?? '0', gstRateSource: taxed[i]?.gstRateSource ?? '', taxable: taxed[i]?.taxable ?? '0', cgst: taxed[i]?.cgst ?? '0',
    sgst: taxed[i]?.sgst ?? '0', igst: taxed[i]?.igst ?? '0', lineTotal: taxed[i]?.lineTotal ?? '0' })));
  const neg = (v: string): Decimal => dec(v).neg();
  const entry = await postEntry(ctx, { kind: 'supplier_credit', businessDate: note.businessDate, source: { table: 'supplier_credits', id: row.id },
    lines: [...signed({ system: 'creditors' }, dec(t.total), { partyId: note.supplierId }), ...signed({ system: 'cogs' }, neg(t.taxable)),
      ...signed({ system: 'input_cgst' }, neg(t.cgst)), ...signed({ system: 'input_sgst' }, neg(t.sgst)), ...signed({ system: 'input_igst' }, neg(t.igst)),
      ...signed({ system: 'round_off' }, neg(t.roundOff))] });
  await tx.update(supplierCredits).set({ postedEntryId: entry.id }).where(eq(supplierCredits.id, row.id));
  return { id: row.id, total: t.total };
}

/** The credits' note number, date and total by id, for a screen that lists what they were booked for. */
export async function supplierCreditsOf(ctx: Ctx, ids: readonly string[]): Promise<Map<string, { noteNumber: string; noteDate: string; total: Money }>> {
  if (ids.length === 0) return new Map();
  const rows = await purchasingTx(ctx).select({ id: supplierCredits.id, noteNumber: supplierCredits.noteNumber, noteDate: supplierCredits.noteDate, total: supplierCredits.total })
    .from(supplierCredits).where(inArray(supplierCredits.id, [...ids]));
  return new Map(rows.map((r) => [r.id, { noteNumber: r.noteNumber, noteDate: r.noteDate, total: r.total as Money }]));
}
