// A purchase order's printout (RAD-136, on RAD-120's engine): what we ask the supplier for, at what rates, with its tax.
// It isn't a tax document, so the supplier's address prints as the screen shows it: with suppliers:contact or pii:read,
// else "Hidden". A draft has no number yet, so it doesn't print. An overseas supplier's order prints in its currency
// only (D-001): no rupee figure, no rate of exchange, no GST.
import { getCompanyProfile, getPartyById } from '@radcore/lib-accounts';
import { amountInWords, asQuantity, dec, formatDate, formatMoney } from '@radcore/lib-common';
import { AppError, type Ctx, type PrintBlock, type PrintDef, rowsWithTexts } from '@radcore/lib-platform';
import { getOrderById } from '../services/orders.ts';
import { needCost, plainOf } from '../services/shared.ts';

export type Detail = string | { masked: string } | null;
type Company = Awaited<ReturnType<typeof getCompanyProfile>>['company'];
const text = (v: Detail): string => (v === null ? '' : typeof v === 'string' ? v : v.masked);
export const oneLine = (parts: readonly string[]) => parts.filter((p) => p !== '').join(', ');
const rupees = (x: string | null): string => (x === null ? '—' : formatMoney(x));
/** A figure in another currency, with at least 2 decimals: "USD 1,250.00". */
const inCurrency = (currency: string, x: string): string =>
  `${currency} ${new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(x as `${number}`)}`;
// What the supplier return's printout shares with this one: us at the top, the supplier under To, and our signature.
export const fromUs = (c: Company): PrintBlock[] => (c === null ? [] : [{ kind: 'text', text: c.legalName, bold: true },
  { kind: 'text', text: oneLine([c.addressLine1, c.addressLine2 ?? '', `${c.city} ${c.pincode}`]) },
  { kind: 'pairs', rows: [['GSTIN', c.gstin], ['State code', c.stateCode]] }]);
export const toSupplier = (s: { name: string; address: string; gstin: string | null; stateCode: string }): PrintBlock[] => [
  { kind: 'text', text: 'To', bold: true }, { kind: 'text', text: s.name }, ...(s.address === '' ? [] : [{ kind: 'text', text: s.address } as const]),
  { kind: 'pairs', rows: [['GSTIN', s.gstin ?? 'Unregistered'], ['State code', s.stateCode]] }];
export const signedFor = (c: Company): PrintBlock[] => (c === null ? [] : [{ kind: 'rule' },
  { kind: 'text', text: `For ${c.legalName}`, align: 'right', bold: true }, { kind: 'text', text: 'Authorised signatory', align: 'right', small: true }]);

async function orderOf(ctx: Ctx, id: string) {
  // A printout is the supplier's document, with every price on it: whole or not at all (RAD-232).
  needCost(ctx, 'print a purchase order');
  const o = plainOf(await getOrderById(ctx, { id }));
  if (o.status === 'draft') throw new AppError('wrong_status', 'A draft purchase order has no number yet: place it to print it');
  const { company } = await getCompanyProfile(ctx);
  const p = await getPartyById(ctx, { id: o.supplierId });
  const shown = ctx.shows('whole', 'suppliers:contact');
  const address = shown ? oneLine([text(p.addressLine1), text(p.addressLine2), `${text(p.city)} ${text(p.pincode)}`.trim()]) : 'Hidden';
  return { ...o, company, supplier: { id: p.id, name: p.name, gstin: p.gstin, stateCode: p.stateCode, country: p.country, address, shown } };
}

export const purchaseOrderPrint: PrintDef<Awaited<ReturnType<typeof orderOf>>> = {
  read: orderOf,
  title: (m) => `Purchase order ${m.number ?? ''}`,
  looks: (m) => (m.supplier.shown ? [{ table: 'parties', id: m.supplier.id }] : []),
  layout: (m, paper) => {
    const c = m.company;
    const a = m.amounts;
    const taxes = ([['CGST', a.cgst], ['SGST', a.sgst], ['IGST', a.igst], ['Round off', a.roundOff]] as const)
      .filter(([, v]) => v !== null && !dec(v).isZero()).map(([label, v]) => ({ label, value: rupees(v) }));
    const head: PrintBlock[] = [
      { kind: 'heading', text: 'Purchase order' },
      ...fromUs(c),
      { kind: 'pairs', rows: [['PO no.', m.number ?? ''], ['Date', formatDate(m.businessDate)],
        ...(m.expectedBy === null ? [] : [['Expected by', formatDate(m.expectedBy)] as const])] },
    ];
    const foot: PrintBlock[] = [...(m.notes === null ? [] : [{ kind: 'text', text: m.notes, small: true } as const]), ...signedFor(c)];
    if (m.currency !== null) {
      const { currency } = m;
      const amount = (l: (typeof m.lines)[number]) => dec(l.qty).times(dec(l.foreignRate ?? '0')).toFixed(2);
      const total = m.lines.reduce((s, l) => s.plus(dec(amount(l))), dec('0')).toFixed(2);
      return [...head,
        { kind: 'text', text: 'To', bold: true }, { kind: 'text', text: m.supplier.name },
        ...[m.supplier.address, m.supplier.country ?? ''].filter((t) => t !== '').map((t) => ({ kind: 'text', text: t }) as const),
        // On the roll a long figure can't sit in a narrow column (it isn't broken inside), so quantity and rate go under the item.
        paper === 'thermal80'
          ? { kind: 'table', columns: [{ label: 'Item', share: 1 }, { label: 'Amount', share: 1, align: 'right' }],
            rows: rowsWithTexts(m.lines, m.texts, (l) => [
              `${l.name} (${l.sku})\n${`${asQuantity(l.qty)} ${l.unit}`.trim()} × ${inCurrency(currency, l.foreignRate ?? '0')}`,
              inCurrency(currency, amount(l))]) }
          : { kind: 'table', columns: [{ label: '#', share: 0.6 }, { label: 'Item', share: 4 }, { label: 'Qty', share: 1.2, align: 'right' },
            { label: 'Rate', share: 1.8, align: 'right' }, { label: 'Amount', share: 2, align: 'right' }],
          rows: rowsWithTexts(m.lines, m.texts, (l) => [String(l.lineNo), `${l.name} (${l.sku})`, `${asQuantity(l.qty)} ${l.unit}`.trim(),
            inCurrency(currency, l.foreignRate ?? '0'), inCurrency(currency, amount(l))]) },
        { kind: 'totals', rows: [{ label: 'Total', value: inCurrency(currency, total), strong: true }] },
        ...foot];
    }
    const blocks: PrintBlock[] = [
      ...head,
      ...toSupplier(m.supplier),
      { kind: 'table', columns: [{ label: '#', share: 0.6, onThermal: false }, { label: 'Item', share: 4 }, { label: 'Qty', share: 1.2, align: 'right' },
        { label: 'Rate', share: 1.8, align: 'right' }, { label: 'GST', share: 1, align: 'right', onThermal: false }, { label: 'Amount', share: 2, align: 'right' }],
      rows: rowsWithTexts(m.lines, m.texts, (l) => [String(l.lineNo), `${l.name} (${l.sku})`, `${asQuantity(l.qty)} ${l.unit}`.trim(), rupees(l.rate),
        l.amounts.gstRate === null ? '—' : `${dec(l.amounts.gstRate).toString()}%`, rupees(l.amounts.lineTotal)]) },
      { kind: 'totals', rows: [{ label: 'Taxable value', value: rupees(a.taxable) }, ...taxes, { label: 'Total', value: rupees(a.total), strong: true }] },
      ...(a.total === null ? [] : [{ kind: 'text', text: amountInWords(a.total), small: true } as const]),
      ...foot,
    ];
    return blocks;
  },
};
