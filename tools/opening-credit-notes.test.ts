// RAD-166 (the architect's ruling on credit notes against documents from Vyapar; GL-058), on made-up sheets: a value
// credit note against an opening invoice, approved by someone else, takes what's owed down, never past the invoice's
// rate line, and is the only thing of it in GSTR-1, with Vyapar's number and date.
import { randomUUID } from 'node:crypto';
import { allocatePayment, openingDocumentById, openingDocumentsPage, recordPayment, reverseCreditApplication } from '@radcore/lib-accounts';
import { moneyString, percentString, unitPriceString, type Money } from '@radcore/lib-common';
import { gstr1Of, putGstRate } from '@radcore/lib-gst';
import { decideApproval, type Principal } from '@radcore/lib-platform';
import { addCreditNote, askCreditNoteApproval, cancelCreditNoteNow, creditNoteApprovalSpec, getCreditNoteById } from '@radcore/lib-sales';
import { checkBooks } from '@radcore/lib-service';
import { addCategory, addItem } from '@radcore/lib-stock';
import { describe, expect, it } from 'vitest';
import { adminUrl, HEADER, ON, openDocumentsWorld } from './open-documents-world.ts';

const m = (s: string) => moneyString().parse(s);

describe.skipIf(!adminUrl)('credit notes against an opening invoice', { timeout: 120_000 }, () => {
  const { su, id, who, q, as, system, first, start, run, upload } = openDocumentsWorld();
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e as { code?: string }).code ?? String(e));
  const inv = (number: string, date: string, pos: string, taxable: string, tax: string, unpaid: string) =>
    `Invoice,Made-up Ravi,${number},${date},15-03-2026,${pos},18,${taxable},${tax},${unpaid}`;
  const userWith = async (name: string, permissions: string[]): Promise<Principal & { kind: 'user' }> => {
    const { rows } = await q(`insert into radcore.users (email, display_name, role) select $1, $2, 'accounts' from p returning id`,
      [`${name}.${randomUUID()}@example.com`, name]);
    return { kind: 'user', userId: first<{ id: string }>(rows)?.id ?? '', permissions, role: 'accounts' };
  };

  it('credits by value up to the line, settles what is unpaid, reports in its own month and restores on cancel', async () => {
    const importer = who('importer');
    await q(`insert into radcore.company (legal_name, gstin, address_line1, city, pincode)
      select 'Made-up Boards Pvt Ltd', '27AAPFU0939F1ZV', 'Plot 4', 'Pune', '411019' from p`);
    const sheet = await upload([HEADER, inv('VY-100', '15-02-2026', '27', '5000', '900', '5900'), inv('VY-101', '15-02-2025', '27', '1000', '180', '1180'),
      inv('VY-102', '15-02-2026', '27', '5000', '900', '5900'), inv('VY-103', '15-02-2026', '29', '200000', '36000', '1000'),
      inv('VY-104', '15-02-2026', '27', '1000.05', '180.01', '1180'),
      'Invoice,Made-up Ravi,VY-105,15-02-2026,15-03-2026,27,0,1000,0,1000', inv('VY-106', '15-02-2026', '27', '100.05', '18.01', '118'),
      inv('VY-107', '15-02-2026', '29', '100.05', '18.01', '118'), inv('VY-108', '15-02-2026', '27', '5000', '900', '5900'), 'Debtors total,,,,,,,,,22296', 'Creditors total,,,,,,,,,0'].join('\n'));
    expect(await run(importer, sheet, false)).toMatchObject({ status: 'checked', problems: [] });
    expect(await run(importer, sheet, true)).toMatchObject({ status: 'committed' });
    const approver = await userWith('approver', ['credit_notes:approve']);
    const clerk = await userWith('clerk', ['credit_notes:write', 'credit_notes:cancel', 'sales:read', 'reports:read', 'payments:write', 'items:write', 'parties:write', 'cost:read', 'gst:write']);
    const item = await as(clerk, async (ctx) => {
      const { id: categoryId } = await addCategory(ctx, { name: 'Made-up boards' });
      return (await addItem(ctx, { sku: 'MADE-UP-1', name: 'Made-up board', categoryId, hsn: '87116020', unit: 'NOS', barcode: null, serialised: false,
        hasChassis: false, purchasePrice: unitPriceString().parse('1') })).id;
    });
    const found = (await as(importer, (ctx) => openingDocumentsPage(ctx, { filter: { type: 'invoice' }, limit: 10 }))).items;
    const invoiceId = (number: string) => found.find((d) => d.number === number)?.id ?? '';
    const read = (number: string) => as(clerk, (ctx) => openingDocumentById(ctx, { type: 'invoice', id: invoiceId(number) }));
    const draft = async (number: string, taxable: string, o: { on?: string; item?: string; refund?: { amount: Money; accountId: string } } = {}) => {
      const [line] = (await read(number)).lines;
      return (await as(clerk, (ctx) => addCreditNote(ctx, { openingInvoiceId: invoiceId(number), kind: 'value', businessDate: o.on ?? ON, locationId: null,
        reason: 'Price agreed down', refund: o.refund ?? null, lines: [{ openingInvoiceLineId: line?.id ?? '', itemId: o.item ?? item, taxable: m(taxable) }] }))).id;
    };
    const post = async (noteId: string) => {
      const asked = await as(clerk, (ctx) => askCreditNoteApproval(ctx, { id: noteId }));
      await as(approver, (ctx) => decideApproval(ctx, creditNoteApprovalSpec, asked.id, { decision: 'approve', versionHash: asked.versionHash }));
      return as(clerk, (ctx) => getCreditNoteById(ctx, { id: noteId }));
    };
    const reported = async () => (await su().query(`select invoice_number, invoice_date::text, document_table, taxable::text, cgst::text, sgst::text,
      igst::text, late, buyer_gstin, invoice_value::text from radcore.gst_outward_lines order by document_number`)).rows;

    // Before the cut-over: earlier months are filed from Vyapar.
    expect(await code(draft('VY-100', '100', { on: '2026-03-31' }))).toBe('date_before_source');
    // Half of the ₹5,900 invoice: ₹2,950 off what's owed, and only the note is in GSTR-1, naming Vyapar's number and date.
    const half = await post(await draft('VY-100', '2500'));
    expect([half.status, half.total, half.late, half.openingInvoiceId, half.applications.map((a) => [a.documentNumber, a.amount])])
      .toEqual(['posted', '2950.00', false, invoiceId('VY-100'), [['VY-100', '2950.00']]]);
    expect((await read('VY-100'))).toMatchObject({ open: '2950.00', lines: [{ left: { taxable: '2500.00', tax: '450.00' } }] });
    expect(await reported()).toEqual([{ invoice_number: 'VY-100', invoice_date: '2026-02-15', document_table: 'credit_notes', taxable: '2500.00',
      cgst: '225.00', sgst: '225.00', igst: '0.00', late: false, buyer_gstin: null, invoice_value: '5900.00' }]);
    // Two notes together can't pass the line.
    expect(await code(draft('VY-100', '2500.01'))).toBe('exceeds_invoice');
    // Cancelled, once its application is reversed: what's left and what's owed are back.
    await as(clerk, (ctx) => reverseCreditApplication(ctx, { id: half.applications[0]?.id ?? '', businessDate: ON, reason: 'Wrong amount' }));
    await as(clerk, (ctx) => cancelCreditNoteNow(ctx, { id: half.id, businessDate: ON, reason: 'Wrong amount' }));
    expect((await read('VY-100'))).toMatchObject({ open: '5900.00', lines: [{ left: { taxable: '5000.00', tax: '900.00' } }] });

    // An invoice of an earlier year is late by Vyapar's date, though its entry is dated the day before the cut-over.
    expect((await post(await draft('VY-101', '100'))).late).toBe(true);
    // An odd paisa: both halves are 90.00, the paisa left over isn't credited as GST, and nothing more fits.
    const odd = await post(await draft('VY-104', '1000.05'));
    expect([odd.cgst, odd.sgst, odd.total, odd.roundOff]).toEqual(['90.00', '90.00', '1180.00', '-0.05']);
    expect((await read('VY-104')).lines[0]?.left).toEqual({ taxable: '0.00', tax: '0.01' });
    expect(await code(draft('VY-104', '0.01'))).toBe('exceeds_invoice');
    // A 0% line: the item's HSN says what kind of nothing it is, and a taxable item is refused.
    await as(clerk, (ctx) => putGstRate(ctx, { hsn: '87116020', effectiveFrom: '2026-01-01', rate: percentString().parse('5'), source: 'Made-up notification',
      note: null, reason: 'Test' }));
    expect(await code(draft('VY-105', '100'))).toBe('not_on_source');
    const nil = await as(clerk, async (ctx) => {
      await putGstRate(ctx, { hsn: '10063010', effectiveFrom: '2026-01-01', rate: percentString().parse('0'), source: 'Made-up notification',
        note: null, reason: 'Test' });
      const { id: categoryId } = await addCategory(ctx, { name: 'Made-up food' });
      return (await addItem(ctx, { sku: 'MADE-UP-0', name: 'Made-up rice', categoryId, hsn: '10063010', unit: 'NOS', barcode: null, serialised: false,
        hasChassis: false, purchasePrice: unitPriceString().parse('1') })).id;
    });
    const free = await post(await draft('VY-105', '100', { item: nil }));
    expect([free.total, free.cgst, free.lines[0]?.gstRate]).toEqual(['100.00', '0.00', '0.000000']);
    expect((await reported()).find((r) => (r as { invoice_number: string }).invoice_number === 'VY-105')).toMatchObject({ taxable: '100.00', cgst: '0.00' });
    // B2C large is judged on all the invoice billed, not the ₹1,000 still unpaid.
    await post(await draft('VY-103', '100'));
    expect((await reported()).find((r) => (r as { invoice_number: string }).invoice_number === 'VY-103')).toMatchObject({ invoice_value: '236000.00', igst: '18.00' });
    // Part paid: the note settles the rest, and only the excess is refunded.
    const cash = first<{ id: string }>((await q("select id from radcore.accounts, p where system_key = 'cash'")).rows)?.id ?? '';
    const paid = await as(clerk, (ctx) => recordPayment(ctx, { kind: 'receipt', partyId: id('ravi'), businessDate: ON, amount: '4000.00' as Money, accountId: cash }));
    await as(clerk, (ctx) => allocatePayment(ctx, { id: paid.id, businessDate: ON, lines: [{ documentTable: 'opening_invoices',
      documentId: invoiceId('VY-102'), amount: '4000.00' as Money }] }));
    expect(await code(draft('VY-102', '2500', { refund: { amount: '1050.01' as Money, accountId: cash } }))).toBe('exceeds_credit');
    const back = await post(await draft('VY-102', '2500', { refund: { amount: '1050.00' as Money, accountId: cash } }));
    expect([back.total, back.applications.map((a) => a.amount), (await read('VY-102')).open]).toEqual(['2950.00', ['1900.00'], '0.00']);

    // The party's GSTIN edited later doesn't change what was filed.
    await q(`update radcore.parties a set gstin = '29AAPFU0939F1ZR' from p where a.id = $1`, [id('ravi')]);
    expect((await reported()).every((r) => (r as { buyer_gstin: string | null }).buyer_gstin === null)).toBe(true);
    expect((await as(system, (ctx) => checkBooks(ctx, {}))).problems).toEqual([]);
    // A line with 18.01 of tax credited in two parts: in the same state the odd paisa is never credited, between states all of it is.
    const heads = async (number: string, taxable: string) => { const n = await post(await draft(number, taxable)); return [n.cgst, n.sgst, n.igst]; };
    expect([await heads('VY-106', '33.35'), await heads('VY-106', '66.70')]).toEqual([['3.00', '3.00', '0.00'], ['6.00', '6.00', '0.00']]);
    expect([await heads('VY-107', '33.35'), await heads('VY-107', '66.70')]).toEqual([['0.00', '0.00', '6.00'], ['0.00', '0.00', '12.01']]);
    expect([(await read('VY-106')).open, (await read('VY-107')).open]).toEqual(['0.00', '0.00']);
    // Two approvals at once, of 60% each: only one posts.
    const both = [await draft('VY-108', '3000'), await draft('VY-108', '3000')];
    const asked = [];
    for (const noteId of both) asked.push(await as(clerk, (ctx) => askCreditNoteApproval(ctx, { id: noteId })));
    const decided = await Promise.all(asked.map((a) => code(as(approver, (ctx) => decideApproval(ctx, creditNoteApprovalSpec, a.id,
      { decision: 'approve', versionHash: a.versionHash })))));
    expect(decided.sort()).toEqual(['ok', 'version_changed']);
    // A registered buyer's notes are in GSTR-1's 9B, with Vyapar's number and date.
    const { table9b } = await as(clerk, (ctx) => gstr1Of(ctx, { month: ON.slice(0, 7) }));
    expect(table9b.cdnr.map((d) => [d.invoiceNumber, d.invoiceDate, d.buyerGstin]).sort()).toEqual(['VY-106', 'VY-106', 'VY-107', 'VY-107', 'VY-108']
      .map((n) => [n, '2026-02-15', '29AAPFU0939F1ZR']));
    expect((await as(system, (ctx) => checkBooks(ctx, {}))).problems).toEqual([]);
    // Once only, still: the step is closed to another file.
    expect(await code(start(importer, sheet, true))).not.toBe('ok');
  });
});
