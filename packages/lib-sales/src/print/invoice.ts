// The tax invoice's printout (RAD-120; ADR-007 §7, Rule 46, CA-35): as it was issued, from its own frozen copy of
// the issuer and buyer (RAD-118's issuedInvoice), so a reprint never reads today's profile (RC-022). Every Rule 46
// particular is on it, including "Tax payable on reverse charge: No" and the ship-to address. A draft has no number,
// so it isn't a tax invoice yet. Its e-invoice, once entered, prints too (ADR-010 §12, Rule 48(4)): the IRN and
// acknowledgement, and while the IRN is live its signed QR as a QR code, drawn in the print thread.
import { amountInWords, dec, formatDate } from '@radcore/lib-common';
import { AppError, type PrintDef, rowsWithTexts } from '@radcore/lib-platform';
import { issuedInvoice } from '../services/invoice-links.ts';
import { amendedGstinOf, billedUnits, invoiceOf } from '../services/invoices.ts';
import { issuerBlocks, partyBlocks, percent, quantity, rupees, signature, stateLabel, taxTotals } from './shared.ts';

type EInvoice = { irn: string; ackNumber: string; ackDate: string; qr: string; live: boolean };
type Issued = Awaited<ReturnType<typeof issuedInvoice>> & { cancelled: boolean; partyId: string; dueDate: string | null; amendedGstin: string | null;
  eInvoice: EInvoice | null; units: ReadonlyMap<number, string> };

export const invoicePrint: PrintDef<Issued> = {
  async read(ctx, id) {
    const r = await invoiceOf(ctx, id, 'sales:read');
    if (r.number === null) throw new AppError('wrong_status', 'This invoice is a draft, so it has no number to print yet');
    const eInvoice = r.irn === null ? null : { irn: r.irn, ackNumber: r.irnAckNumber ?? '', ackDate: r.irnAckDate ?? '', qr: r.irnQr ?? '',
      live: r.irnCancelledAt === null };
    return { ...(await issuedInvoice(ctx, { ...r, number: r.number })), cancelled: r.status === 'cancelled', partyId: r.partyId, dueDate: r.dueDate,
      amendedGstin: await amendedGstinOf(ctx, id), eInvoice, units: await billedUnits(ctx, id, r.cancelledAt) };
  },
  title: (m) => `Tax invoice ${m.number}`,
  // Its frozen buyer's address is on every copy (Rule 46): a look at the party, so the audit shows who printed it.
  looks: (m) => [{ table: 'parties', id: m.partyId }],
  layout: (m) => {
    // Without the column, rate times quantity doesn't come to the taxable value and nothing says why (D-107).
    const discounted = m.lines.some((l) => !dec(l.discountPercent).isZero());
    // Each line's units in a row of their own under it, full width: a long list runs on to the next page, which a cell
    // of the line's row can't (auditor-backend on D-015).
    const units = m.lines.flatMap((l, i) => {
      const text = m.units.get(l.lineNo);
      return text === undefined ? [] : [{ afterLine: i + 1, kind: 'note', text }];
    });
    return [
      { kind: 'heading', text: m.cancelled ? 'Tax invoice (cancelled)' : 'Tax invoice' },
      ...issuerBlocks(m.issuer),
      { kind: 'pairs', rows: [['Invoice no.', m.number], ['Date', formatDate(m.businessDate)], ...(m.dueDate === null ? [] : [['Due date', formatDate(m.dueDate)] as const]),
        ['Place of supply', stateLabel(m.placeOfSupply ?? m.buyer.stateCode)]] },
      ...(m.eInvoice === null ? [] : [{ kind: 'pairs', rows: [['IRN', m.eInvoice.irn], ['Ack. no.', m.eInvoice.ackNumber],
        ['Ack. date', formatDate(m.eInvoice.ackDate)]] } as const,
      m.eInvoice.live ? { kind: 'qr', text: m.eInvoice.qr, width: 96 } as const : { kind: 'text', text: 'IRN cancelled on the portal', small: true } as const]),
      ...partyBlocks('Bill to', m.buyer),
      // A corrected GSTIN (ADR-010 §5): the invoice stands as issued, and says what GSTR-1 now reports.
      ...(m.amendedGstin === null ? [] : [{ kind: 'pairs', rows: [['Amended: buyer GSTIN', m.amendedGstin]] } as const]),
      ...(m.shipTo === null || m.shipTo.name === m.issuer.legalName ? [] : [{ kind: 'text', text: 'Ship to', bold: true } as const, { kind: 'text', text: m.shipTo.name } as const,
        { kind: 'text', text: m.shipTo.address } as const, { kind: 'pairs', rows: [['State', stateLabel(m.shipTo.stateCode)]] } as const]),
      { kind: 'table', columns: [{ label: '#', share: 0.6, onThermal: false }, { label: 'Item', share: 4 }, { label: 'HSN', share: 1.7 },
        { label: 'Qty', share: 1.2, align: 'right' }, { label: 'Rate', share: 1.8, align: 'right', onThermal: false },
        ...(discounted ? [{ label: 'Disc.', share: 1, align: 'right', onThermal: false } as const] : []),
        { label: 'Taxable', share: 2, align: 'right', onThermal: false }, { label: 'GST', share: 1, align: 'right', onThermal: false },
        { label: 'Amount', share: 2, align: 'right' }],
      rows: rowsWithTexts(m.lines, [...units, ...m.texts], (l) => [String(l.lineNo), `${l.name}${l.unitCondition === null ? '' : ` (${l.unitCondition})`}`,
        l.hsn ?? '', quantity(l.qty, l.unit), rupees(l.rate), ...(discounted ? [percent(l.discountPercent)] : []), rupees(l.taxable),
        percent(l.gstRate), rupees(l.lineTotal)]) },
      { kind: 'totals', rows: taxTotals({ ...m, roundOff: m.roundOff }) },
      { kind: 'text', text: amountInWords(m.total), small: true },
      { kind: 'text', text: 'Tax payable on reverse charge: No', small: true },
      ...signature(m.issuer.legalName),
    ];
  },
};
