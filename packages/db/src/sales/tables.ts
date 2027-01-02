// lib-sales's quotes, orders, deliveries and delivery returns (M3-08, RAD-112), and invoices (M3-09, RAD-113).
// SQL zone (ADR-002 §3): `sql` only as a CHECK's argument or a generated column.
import { sql } from 'drizzle-orm';
import { boolean, check, date, index, smallint, text, timestamp, type AnyPgColumn, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { journalEntries, parties } from '../accounts/tables.ts';
import { leads } from '../crm/tables.ts';
import { agents } from './tables-agents.ts';
import { boundedText, createdMoment, frozenLine, frozenTotals, id, json, money, percent, postingColumns, qty, radcoreTable,
  textColumns, unitPrice } from '../columns.ts';
import { items, locations } from '../stock/tables.ts';
import { priceLists, priceListVersions } from './tables-prices.ts';

// A quote's or order's totals are worked out as an invoice's when it's sent or confirmed, and never again (RAD-112).
type Totals = { [K in keyof ReturnType<typeof frozenTotals>]: AnyPgColumn } & { status: AnyPgColumn };
type Line = { [K in keyof ReturnType<typeof frozenLine>]: AnyPgColumn };
// The version an override of its checks was approved for (sales:override, M3-07), and what the party would owe after
// it as judged (RAD-135): a balance grown past that is asked again. overrideAfter is kept out of the hash.
const override = () => ({ overrideVersion: text(), overrideAfter: money({ signed: true }) });
/** A header's frozen totals: all or none, none exactly while a draft, and ADR-005 §2's identity. */
const totalsChecks = (table: string, t: Totals) => [
  check(`ck_${table}_frozen`, sql`num_nulls(${t.placeOfSupply}, ${t.taxable}, ${t.cgst}, ${t.sgst}, ${t.igst}, ${t.roundOff}, ${t.total}) in (0, 7)
    and (${t.status} = 'draft') = (${t.total} is null) and coalesce(${t.placeOfSupply}, '00') ~ '^[0-9]{2}$'`),
  check(`ck_${table}_identity`, sql`${t.total} = ${t.taxable} + ${t.cgst} + ${t.sgst} + ${t.igst} + ${t.roundOff}
    and abs(${t.roundOff}) < 1 and ${t.cgst} = ${t.sgst} and (${t.igst} = 0 or ${t.cgst} = 0)`),
];
/** A line's frozen figures: all or none, and its row identity. */
const lineChecks = (table: string, t: Line) => [
  check(`ck_${table}_frozen`, sql`num_nulls(${t.gstRate}, ${t.gstRateSource}, ${t.taxable}, ${t.cgst}, ${t.sgst}, ${t.igst}, ${t.lineTotal}) in (0, 7)`),
  check(`ck_${table}_identity`, sql`${t.lineTotal} = ${t.taxable} + ${t.cgst} + ${t.sgst} + ${t.igst}
    and ${t.cgst} = ${t.sgst} and (${t.igst} = 0 or ${t.cgst} = 0)`),
];

/** The CHECKs a text row holds: its kind, its length by kind (a section's 100, a note's 500) and its place (RAD-228). */
const textChecks = (table: string, t: { afterLine: AnyPgColumn; seq: AnyPgColumn; kind: AnyPgColumn; text: AnyPgColumn }) => [
  check(`ck_${table}_kind`, sql`${t.kind} in ('section', 'note') and char_length(${t.text}) between 1 and case ${t.kind} when 'section' then 100 else 500 end`),
  check(`ck_${table}_place`, sql`${t.afterLine} >= 0 and ${t.seq} >= 0`),
];
/** A quote (ADR-007 §1, M3-08); it posts nothing. Draft → sent (numbered, QT) → accepted (making a draft order),
 * declined or expired. A draft has no number, so thrown-away drafts leave no gaps (§3). */
export const salesQuotes = radcoreTable('sales_quotes', {
  id: id(), createdAt: createdMoment(),
  number: text().unique(),
  partyId: uuid().notNull().references(() => parties.id, { onDelete: 'restrict' }),
  // The lead this quote was made from (RAD-229): one live one per lead (`liveLeadId`); a declined or expired one can be followed.
  leadId: uuid().references(() => leads.id, { onDelete: 'restrict' }),
  // The lead while the quote is live, so a lead has one live quote: a declined or expired one doesn't count, and the
  // lead can be quoted again (RAD-229).
  liveLeadId: uuid().generatedAlwaysAs(sql`case when status in ('draft', 'sent', 'accepted') then lead_id end`),
  businessDate: date({ mode: 'string' }).notNull(),
  // Its PDF by email (RAD-229): when it was last asked for, and when it last went, sent by whom.
  emailQueuedAt: timestamp({ withTimezone: true }),
  emailedAt: timestamp({ withTimezone: true }),
  emailedBy: text(),
  validUntil: date({ mode: 'string' }),
  status: text().notNull().default('draft'),
  notes: boundedText({ max: 500 }),
  ...frozenTotals(),
}, (t) => [
  ...totalsChecks('sales_quotes', t),
  index('ix_sales_quotes_party').on(t.partyId),
  index('ix_sales_quotes_lead').on(t.leadId),
  uniqueIndex('ux_sales_quotes_live_lead').on(t.liveLeadId),
  index('ix_sales_quotes_date').on(t.businessDate, t.createdAt, t.id),
  // lib-common's SALES_QUOTE_STATUSES, written out (L1); tools/sales-lists.test.ts holds them equal.
  check('ck_sales_quotes_status', sql`${t.status} in ('draft', 'sent', 'accepted', 'declined', 'expired')`),
  check('ck_sales_quotes_number', sql`(${t.status} = 'draft') = (${t.number} is null)`),
  check('ck_sales_quotes_valid_until', sql`${t.validUntil} is null or ${t.validUntil} >= ${t.businessDate}`),
]);

/** A quote's line: rate per unit before GST, less a discount (RAD-98's limits apply). */
export const salesQuoteLines = radcoreTable('sales_quote_lines', {
  id: id(),
  quoteId: uuid().notNull().references(() => salesQuotes.id, { onDelete: 'cascade' }),
  lineNo: smallint().notNull(),
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  qty: qty({ line: true }).notNull(),
  rate: unitPrice().notNull(),
  discountPercent: percent().notNull().default('0'),
  ...frozenLine(),
}, (t) => [
  ...lineChecks('sales_quote_lines', t),
  uniqueIndex('ux_sales_quote_lines_line').on(t.quoteId, t.lineNo),
  index('ix_sales_quote_lines_item').on(t.itemId),
]);

/** A quote's sections and notes (RAD-228): written with its lines, copied to the order it becomes. */
export const salesQuoteTexts = radcoreTable('sales_quote_texts', {
  ...textColumns(),
  quoteId: uuid().notNull().references(() => salesQuotes.id, { onDelete: 'cascade' }),
}, (t) => [...textChecks('sales_quote_texts', t), uniqueIndex('ux_sales_quote_texts_place').on(t.quoteId, t.afterLine, t.seq)]);

/** An order (ADR-007 §1, M3-08); it posts nothing. Draft → confirmed (numbered, SO, after M3-07's checks) → closed,
 * when every line is delivered or closed short with a reason (RC-125), or cancelled. A quote makes at most one order. */
export const salesOrders = radcoreTable('sales_orders', {
  id: id(), createdAt: createdMoment(),
  number: text().unique(),
  partyId: uuid().notNull().references(() => parties.id, { onDelete: 'restrict' }),
  // Its party's price list, else the default, copied when it's made (RAD-113).
  priceListId: uuid().references(() => priceLists.id, { onDelete: 'restrict' }),
  quoteId: uuid().unique().references(() => salesQuotes.id, { onDelete: 'restrict' }),
  businessDate: date({ mode: 'string' }).notNull(),
  status: text().notNull().default('draft'),
  notes: boundedText({ max: 500 }),
  closeReason: boundedText({ max: 500 }),
  // Where this order's goods go, when it has its own address (an online order, RC-139): its state decides the place of supply.
  shipToName: boundedText({ max: 200 }),
  shipToAddress: boundedText({ max: 400 }),
  shipToStateCode: text(),
  // What the customer paid in the online store before the order reached us (RC-138): its credit check takes it as paid now.
  paidOnline: money(),
  // Who earns commission on it (D-055), if anyone.
  agentId: uuid().references(() => agents.partyId, { onDelete: 'restrict' }),
  // 'job': the quick bill a service job's hand-back makes (ADR-011 §6); null for every other order. Only lib-service sets it.
  source: text(),
  // Its goods are handed over at the shop (a quick bill's, RAD-255): no ship-to, and its invoice is taxed at the shop however it's billed.
  handedOver: boolean().notNull().default(false),
  ...override(),
  ...frozenTotals(),
}, (t) => [
  ...totalsChecks('sales_orders', t),
  check('ck_sales_orders_source', sql`${t.source} is null or ${t.source} = 'job'`),
  check('ck_sales_orders_ship_to', sql`${t.shipToStateCode} ~ '^[0-9]{2}$' or (${t.shipToStateCode} is null and ${t.shipToName} is null and ${t.shipToAddress} is null)`),
  index('ix_sales_orders_price_list').on(t.priceListId),
  index('ix_sales_orders_party').on(t.partyId),
  index('ix_sales_orders_agent').on(t.agentId),
  index('ix_sales_orders_date').on(t.businessDate, t.createdAt, t.id),
  // lib-common's SALES_ORDER_STATUSES, written out (L1); tools/sales-lists.test.ts holds them equal.
  check('ck_sales_orders_status', sql`${t.status} in ('draft', 'confirmed', 'closed', 'cancelled')`),
  check('ck_sales_orders_number', sql`(${t.status} = 'draft') = (${t.number} is null)`),
  check('ck_sales_orders_reason', sql`${t.closeReason} is null or ${t.status} in ('closed', 'cancelled')`),
  check('ck_sales_orders_cancel_reason', sql`${t.status} <> 'cancelled' or ${t.closeReason} is not null`),
]);

/** An order's sections and notes (RAD-228), as a quote's. */
export const salesOrderTexts = radcoreTable('sales_order_texts', {
  ...textColumns(),
  orderId: uuid().notNull().references(() => salesOrders.id, { onDelete: 'cascade' }),
}, (t) => [...textChecks('sales_order_texts', t), uniqueIndex('ux_sales_order_texts_place').on(t.orderId, t.afterLine, t.seq)]);

/** An order's line, as a quote's. */
export const salesOrderLines = radcoreTable('sales_order_lines', {
  id: id(),
  orderId: uuid().notNull().references(() => salesOrders.id, { onDelete: 'cascade' }),
  lineNo: smallint().notNull(),
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  qty: qty({ line: true }).notNull(),
  rate: unitPrice().notNull(),
  discountPercent: percent().notNull().default('0'),
  // The list's rate on the order's date, or on its quote's day where that is lower (D-075), and that rate's version: set
  // by the service, never from input (the architect on RAD-113, #256).
  listRate: unitPrice(),
  listVersionId: uuid().references(() => priceListVersions.id, { onDelete: 'restrict' }),
  // A job's warranty line (ADR-011 §6): at rate 0, the discount, below-cost and no-list-rate checks skip it. Only lib-service sets it.
  warranty: boolean().notNull().default(false),
  ...frozenLine(),
}, (t) => [
  ...lineChecks('sales_order_lines', t),
  check('ck_sales_order_lines_warranty', sql`not ${t.warranty} or ${t.rate} = 0`),
  uniqueIndex('ux_sales_order_lines_line').on(t.orderId, t.lineNo),
  index('ix_sales_order_lines_list_version').on(t.listVersionId),
  index('ix_sales_order_lines_item').on(t.itemId),
]);

/** A delivery (challan, ADR-007 §1, ADR-006 §6, F5) against its order's lines, from one place. Posting takes the goods
 * out at the place's average through Goods Delivered Not Invoiced (entry `delivery`); its number (DC) is drawn last. */
export const deliveries = radcoreTable('deliveries', {
  id: id(), createdAt: createdMoment(),
  status: text().notNull().default('draft'),
  number: text().unique(),
  orderId: uuid().notNull().references(() => salesOrders.id, { onDelete: 'restrict' }),
  partyId: uuid().notNull().references(() => parties.id, { onDelete: 'restrict' }),
  locationId: uuid().notNull().references(() => locations.id, { onDelete: 'restrict' }),
  businessDate: date({ mode: 'string' }).notNull(),
  notes: boundedText({ max: 500 }),
  // Record scope (ADR-001 §6a, ADR-007 §1): its order's owner, copied when it's made, so a salesperson sees the
  // delivery of their own order. A principal key ("user:<id>"), as created_by is.
  owner: text().notNull(),
  ...override(),
  ...postingColumns(() => journalEntries.id, { cancelled: 'cancelEntryId' }),
}, (t) => [
  index('ix_deliveries_order').on(t.orderId),
  index('ix_deliveries_party_date').on(t.partyId, t.businessDate),
  index('ix_deliveries_location').on(t.locationId),
  index('ix_deliveries_date').on(t.businessDate, t.createdAt, t.id),
  index('ix_deliveries_owner').on(t.owner),
]);

/** A delivery's line, with the batches (null: "batch unknown", negative-stock mode) and serials picked. Posting writes
 * its cost (`value`) and what it sold for (`taxable`, `gst`), which GDNI holds until it's invoiced or returned. */
export const deliveryLines = radcoreTable('delivery_lines', {
  id: id(),
  deliveryId: uuid().notNull().references(() => deliveries.id, { onDelete: 'cascade' }),
  lineNo: smallint().notNull(),
  orderLineId: uuid().notNull().references(() => salesOrderLines.id, { onDelete: 'restrict' }),
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  qty: qty({ line: true }).notNull(),
  picks: json().notNull(),
  value: money(),
  taxable: money(),
  gst: money(),
  // The item's name as the line posted (D-066), stamped by stamp_item_name with the posted figures.
  itemName: text(),
}, (t) => [
  check('ck_delivery_lines_item_name', sql`(${t.itemName} is null) = (${t.value} is null)`),
  uniqueIndex('ux_delivery_lines_line').on(t.deliveryId, t.lineNo),
  index('ix_delivery_lines_order_line').on(t.orderLineId),
  index('ix_delivery_lines_item').on(t.itemId),
  check('ck_delivery_lines_posted', sql`(${t.value} is null) = (${t.taxable} is null) and (${t.taxable} is null) = (${t.gst} is null)`),
]);

/** A delivery return (ADR-006 §4, F5's variant): goods back before they're invoiced. Posting puts each line back at its
 * share of what it went out at (the last return clears what's left), releasing GDNI (entry `delivery_return`); its
 * number (DR) is drawn last. */
export const deliveryReturns = radcoreTable('delivery_returns', {
  id: id(), createdAt: createdMoment(),
  status: text().notNull().default('draft'),
  number: text().unique(),
  deliveryId: uuid().notNull().references(() => deliveries.id, { onDelete: 'restrict' }),
  partyId: uuid().notNull().references(() => parties.id, { onDelete: 'restrict' }),
  locationId: uuid().notNull().references(() => locations.id, { onDelete: 'restrict' }),
  businessDate: date({ mode: 'string' }).notNull(),
  notes: boundedText({ max: 500 }),
  // Why the goods came back (D-059): asked for on every return, empty only on those from before it was.
  reason: boundedText({ max: 500 }),
  // Record scope: its delivery's owner, copied when it's made (ADR-007 §1).
  owner: text().notNull(),
  ...postingColumns(() => journalEntries.id, { cancelled: 'cancelEntryId' }),
}, (t) => [
  index('ix_delivery_returns_delivery').on(t.deliveryId),
  index('ix_delivery_returns_party_date').on(t.partyId, t.businessDate),
  index('ix_delivery_returns_location').on(t.locationId),
  index('ix_delivery_returns_date').on(t.businessDate, t.createdAt, t.id),
  index('ix_delivery_returns_owner').on(t.owner),
]);

/** A return's line, into the batches it left with; posting writes its share of the line's value, taxable and GST. */
export const deliveryReturnLines = radcoreTable('delivery_return_lines', {
  id: id(),
  returnId: uuid().notNull().references(() => deliveryReturns.id, { onDelete: 'cascade' }),
  lineNo: smallint().notNull(),
  deliveryLineId: uuid().notNull().references(() => deliveryLines.id, { onDelete: 'restrict' }),
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  qty: qty({ line: true }).notNull(),
  picks: json().notNull(),
  value: money(),
  taxable: money(),
  gst: money(),
}, (t) => [
  uniqueIndex('ux_delivery_return_lines_line').on(t.returnId, t.lineNo),
  index('ix_delivery_return_lines_delivery_line').on(t.deliveryLineId),
  index('ix_delivery_return_lines_item').on(t.itemId),
  check('ck_delivery_return_lines_posted', sql`(${t.value} is null) = (${t.taxable} is null) and (${t.taxable} is null) = (${t.gst} is null)`),
]);

/** An invoice (ADR-007 §1–§4, §7; ADR-006 §6, F6, F7; RC-022, RC-113) of posted deliveries' lines; allocations' cancel
 * guard applies (ADR-005 §7a). Posting freezes issuer, buyer and place of supply, and posts Dr Debtors, Cr Sales and
 * Output GST, the round-off, and Dr COGS, Cr GDNI; its number (INV) is drawn last. `total`, gross after round-off, is
 * what receipts are allocated against (RAD-116). */
export const invoices = radcoreTable('invoices', {
  id: id(), createdAt: createdMoment(),
  status: text().notNull().default('draft'),
  number: text().unique(),
  partyId: uuid().notNull().references(() => parties.id, { onDelete: 'restrict' }),
  // The list a changed line's discount is measured from (its party's, else the default), copied when it's made.
  priceListId: uuid().references(() => priceLists.id, { onDelete: 'restrict' }),
  businessDate: date({ mode: 'string' }).notNull(),
  notes: boundedText({ max: 500 }),
  // Record scope (ADR-007 §7, the architect on RAD-113): its deliveries' shared owner, else its maker; frozen at posting.
  owner: text().notNull(),
  // Who earns commission on it (D-055), if anyone.
  agentId: uuid().references(() => agents.partyId, { onDelete: 'restrict' }),
  // Its own due date (RAD-255), instead of the party's credit days after its date.
  dueDate: date({ mode: 'string' }),
  // Where the goods go, if not the buyer's address (Rule 46): its state decides the place of supply (CA-08).
  shipToName: boundedText({ max: 200 }),
  shipToAddress: boundedText({ max: 400 }),
  shipToStateCode: text(),
  // Frozen at posting (RC-022) from the company profile and the party.
  issuerLegalName: boundedText({ max: 200 }),
  issuerGstin: text(),
  issuerAddressLine1: boundedText({ max: 200 }),
  issuerAddressLine2: boundedText({ max: 200 }),
  issuerCity: boundedText({ max: 100 }),
  issuerPincode: text(),
  issuerStateCode: text(),
  buyerName: boundedText({ max: 200 }),
  buyerGstin: text(),
  buyerAddressLine1: boundedText({ max: 200 }),
  buyerAddressLine2: boundedText({ max: 200 }),
  buyerCity: boundedText({ max: 100 }),
  buyerPincode: text(),
  buyerStateCode: text(),
  placeOfSupply: text(),
  // The e-commerce operator it was sold through (ADR-010 §2, CA-07, RAD-154), for GSTR-1 4C, 7 and 14; Shopify isn't one.
  ecommerceGstin: text(),
  // Whether the buyer was a franchise, frozen at posting, so editing the party later moves no warranty (D-054).
  toFranchise: boolean().notNull().default(false),
  // The e-invoice (ADR-010 §12, RC-116), entered by hand once it's posted, each written once.
  irn: text(), irnAckNumber: boundedText({ max: 20 }), irnAckDate: date({ mode: 'string' }), irnQr: boundedText({ max: 2331 }),
  irnCancelledAt: timestamp({ withTimezone: true }),
  // Written at posting: the lines' sums, and the round-off to the rupee (ADR-005 §2).
  taxable: money().notNull().default('0'),
  cgst: money().notNull().default('0'),
  sgst: money().notNull().default('0'),
  igst: money().notNull().default('0'),
  cess: money().notNull().default('0'),
  roundOff: money({ signed: true }).notNull().default('0'),
  total: money().notNull().default('0'),
  ...override(),
  ...postingColumns(() => journalEntries.id, { cancelled: 'cancelEntryId', posted: 'own' }),
}, (t) => [
  // Posted, it also has its frozen issuer and place of supply.
  check('ck_invoices_posted', sql`(${t.status} = 'draft') = (${t.number} is null) and (${t.status} <> 'draft' or ${t.postedEntryId} is null)
    and (${t.status} = 'draft') = (${t.issuerGstin} is null) and (${t.status} = 'draft') = (${t.placeOfSupply} is null)`),
  // ADR-005 §2's identity; the lines against the header are checked at commit (RA006).
  check('ck_invoices_identity', sql`${t.total} = ${t.taxable} + ${t.cgst} + ${t.sgst} + ${t.igst} + ${t.cess} + ${t.roundOff}
    and abs(${t.roundOff}) < 1 and ${t.cgst} = ${t.sgst} and (${t.igst} = 0 or ${t.cgst} = 0)`),
  check('ck_invoices_irn', sql`(${t.irn} is null or ${t.irn} ~ '^[0-9a-f]{64}$' and ${t.status} <> 'draft') and (${t.irn} is null) = (${t.irnAckNumber} is null)
    and (${t.irn} is null) = (${t.irnAckDate} is null) and (${t.irn} is null) = (${t.irnQr} is null) and (${t.irnCancelledAt} is null or ${t.irn} is not null)`),
  check('ck_invoices_due_date', sql`${t.dueDate} is null or ${t.dueDate} between ${t.businessDate} and ${t.businessDate} + 365`),
  // A live IRN blocks cancelling (irn_live): its cancellation on the portal is recorded first.
  check('ck_invoices_irn_live', sql`${t.status} <> 'cancelled' or ${t.irn} is null or ${t.irnCancelledAt} is not null`),
  check('ck_invoices_ecommerce_gstin',sql`${t.ecommerceGstin} is null or ${t.ecommerceGstin} ~ '^[0-9]{2}[A-Z0-9]{13}$'`),
  check('ck_invoices_state_codes', sql`coalesce(${t.shipToStateCode}, '00') ~ '^[0-9]{2}$' and coalesce(${t.issuerStateCode}, '00') ~ '^[0-9]{2}$'
    and coalesce(${t.buyerStateCode}, '00') ~ '^[0-9]{2}$' and coalesce(${t.placeOfSupply}, '00') ~ '^[0-9]{2}$'`),
  index('ix_invoices_party_date').on(t.partyId, t.businessDate),
  index('ix_invoices_date').on(t.businessDate, t.createdAt, t.id),
  index('ix_invoices_owner').on(t.owner),
  index('ix_invoices_price_list').on(t.priceListId),
  index('ix_invoices_agent').on(t.agentId),
]);

/** An invoice's sections and notes (RAD-228): fixed once it posts, as its lines are (guard_document_line). */
export const invoiceTexts = radcoreTable('invoice_texts', {
  ...textColumns(),
  invoiceId: uuid().notNull().references(() => invoices.id, { onDelete: 'cascade' }),
}, (t) => [...textChecks('invoice_texts', t), uniqueIndex('ux_invoice_texts_place').on(t.invoiceId, t.afterLine, t.seq)]);

/** An invoice's line, at the order line's rate unless changed (then the price check runs, ADR-007 §9). Posting copies
 * the HSN and GST rate, and writes the goods' cost from GDNI to COGS (`cost`) and its share of the delivery line's
 * taxable and GST (`deliveryTaxable`, `deliveryGst`); the last of a delivery line's returns and invoices clears what's
 * left (ADR-006 §4). */
export const invoiceLines = radcoreTable('invoice_lines', {
  id: id(),
  invoiceId: uuid().notNull().references(() => invoices.id, { onDelete: 'cascade' }),
  lineNo: smallint().notNull(),
  deliveryLineId: uuid().notNull().references(() => deliveryLines.id, { onDelete: 'restrict' }),
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  qty: qty({ line: true }).notNull(),
  rate: unitPrice().notNull(),
  discountPercent: percent().notNull().default('0'),
  // Its order line's list rate when its price is unchanged, else the invoice's list's on its date (RAD-113).
  listRate: unitPrice(),
  listVersionId: uuid().references(() => priceListVersions.id, { onDelete: 'restrict' }),
  hsn: text(),
  gstRate: percent(),
  gstRateSource: boundedText({ max: 200 }),
  taxable: money(),
  cgst: money(),
  sgst: money(),
  igst: money(),
  // Held at 0 until lib-gst has cess rates (CA-50; the architect on RAD-113); no CHECK pins it.
  cessAdValorem: money().notNull().default('0'),
  cessPerUnitAmount: money().notNull().default('0'),
  lineTotal: money(),
  cost: money(),
  deliveryTaxable: money(),
  deliveryGst: money(),
  // The worst condition of the units it bills when not all are new, so the buyer is told (the architect on RAD-112).
  unitCondition: text(),
  // Its GST rate row's supply kind, frozen with the rate at posting (ADR-010 §2, RAD-154); null exactly while it has none.
  supplyKind: text(),
  // The item's name as the line posted (D-066), stamped by stamp_item_name with the posted figures.
  itemName: text(),
}, (t) => [
  check('ck_invoice_lines_item_name', sql`(${t.itemName} is null) = (${t.gstRate} is null)`),
  check('ck_invoice_lines_supply_kind', sql`(${t.supplyKind} is null) = (${t.gstRate} is null) and (${t.supplyKind} is null
    or (${t.supplyKind} in ('taxable', 'nil', 'exempt', 'non_gst') and (${t.supplyKind} = 'taxable') = (${t.gstRate} > 0)))`),
  check('ck_invoice_lines_unit_condition', sql`${t.unitCondition} is null or ${t.unitCondition} in ('demo', 'used', 'damaged')`),
  uniqueIndex('ux_invoice_lines_line').on(t.invoiceId, t.lineNo),
  index('ix_invoice_lines_list_version').on(t.listVersionId),
  index('ix_invoice_lines_delivery_line').on(t.deliveryLineId),
  index('ix_invoice_lines_item').on(t.itemId),
  check('ck_invoice_lines_posted', sql`num_nulls(${t.hsn}, ${t.gstRate}, ${t.gstRateSource}, ${t.taxable}, ${t.cgst}, ${t.sgst}, ${t.igst},
    ${t.lineTotal}, ${t.cost}, ${t.deliveryTaxable}, ${t.deliveryGst}) in (0, 11)`),
  check('ck_invoice_lines_identity', sql`${t.lineTotal} = ${t.taxable} + ${t.cgst} + ${t.sgst} + ${t.igst} + ${t.cessAdValorem} + ${t.cessPerUnitAmount}
    and ${t.cgst} = ${t.sgst} and (${t.igst} = 0 or ${t.cgst} = 0)`),
]);
