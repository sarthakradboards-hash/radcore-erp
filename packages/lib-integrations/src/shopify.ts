// Shopify's order webhooks (RAD-197; ADR-013 §2): `X-Shopify-Hmac-Sha256`, the base64 HMAC-SHA256 of the raw body under
// the app's secret, and the order's own shape. One path per topic, so no header says what a body means. Prices are
// strings, kept as sent: lib-sales does the arithmetic.
import { createHmac } from 'node:crypto';
import type { WebhookCheck } from '@radcore/lib-platform';
import { z } from 'zod';
import { sameSecret } from './hub.ts';

/** Whether a delivery carries a signature of the right shape at all: the check before the secret is read. */
export const shopifySigned = (_raw: Buffer, header: (name: string) => string | undefined): boolean =>
  /^[A-Za-z0-9+/]{43}=$/.test(header('x-shopify-hmac-sha256') ?? '');

/** The base64 HMAC of the raw bytes. The delivery id is Shopify's event id, else its webhook id, else none (the body hash). */
export function shopifySignature(raw: Buffer, header: (name: string) => string | undefined, secret: string | null): WebhookCheck {
  if (secret === null || secret === '') return { valid: false };
  const want = createHmac('sha256', secret).update(raw).digest('base64');
  if (!sameSecret(header('x-shopify-hmac-sha256') ?? '', want)) return { valid: false };
  return { valid: true, deliveryId: header('x-shopify-event-id') ?? header('x-shopify-webhook-id') ?? null };
}

const money = z.string().regex(/^-?\d{1,12}(\.\d{1,4})?$/);
const text = (max: number) => z.string().trim().max(max);
const ORDER = z.object({
  id: z.union([z.string().regex(/^\d{1,20}$/), z.number().int().positive()]).transform(String),
  name: text(40).optional(),
  test: z.boolean().default(false),
  updated_at: z.iso.datetime({ offset: true }),
  cancelled_at: z.iso.datetime({ offset: true }).nullish(),
  taxes_included: z.boolean().default(false),
  financial_status: z.string().max(30).nullish(),
  currency: z.string().length(3).default('INR'),
  total_price: money.optional(),
  phone: text(30).nullish(),
  email: text(254).nullish(),
  customer: z.object({ first_name: text(100).nullish(), last_name: text(100).nullish(), phone: text(30).nullish(),
    email: text(254).nullish() }).nullish(),
  shipping_address: z.object({ name: text(200).nullish(), address1: text(200).nullish(), address2: text(200).nullish(),
    city: text(100).nullish(), province_code: text(10).nullish(), zip: text(10).nullish(), phone: text(30).nullish() }).nullish(),
  line_items: z.array(z.object({
    variant_id: z.union([z.string().regex(/^\d{1,20}$/), z.number().int().positive()]).nullish().transform((v) => (v == null ? null : String(v))),
    sku: text(64).nullish(), title: text(200).default(''),
    quantity: z.int().positive().max(100_000).transform(String),
    price: money, total_discount: money.default('0'),
    tax_lines: z.array(z.object({ price: money })).max(10).default([]),
  })).min(1).max(500),
});

export type ShopifyOrder = {
  externalId: string; label: string | null; test: boolean; updatedAt: Date; cancelled: boolean; prepaid: boolean; taxesIncluded: boolean; currency: string;
  phone: string | null; email: string | null; name: string | null;
  shipTo: { name: string | null; address: string | null; city: string | null; stateCode: string | null; provinceCode: string | null; pincode: string | null };
  lines: { variantId: string | null; sku: string | null; title: string; qty: string; price: string; discount: string; tax: string[] }[];
};

// Shopify's two-letter province code to the GST state code (CA-08), for India.
const GST_STATE: Readonly<Record<string, string>> = { JK: '01', HP: '02', PB: '03', CH: '04', UT: '05', UK: '05', HR: '06', DL: '07', RJ: '08',
  UP: '09', BR: '10', SK: '11', AR: '12', NL: '13', MN: '14', MZ: '15', TR: '16', ML: '17', AS: '18', WB: '19', JH: '20', OR: '21', OD: '21',
  CT: '22', CG: '22', MP: '23', GJ: '24', DN: '26', DD: '26', DH: '26', MH: '27', KA: '29', GA: '30', LD: '31', KL: '32', TN: '33', PY: '34',
  AN: '35', TG: '36', TS: '36', AP: '37', LA: '38' };

/** An order's figures from its webhook body; throws when it isn't one (the job treats that as refused). */
export function parseShopifyOrder(payload: string): ShopifyOrder {
  const o = ORDER.parse(JSON.parse(payload));
  const c = o.customer;
  const s = o.shipping_address;
  const name = s?.name || [c?.first_name, c?.last_name].filter(Boolean).join(' ') || null;
  const province = s?.province_code?.toUpperCase() ?? null;
  return {
    externalId: o.id, label: o.name ?? null, test: o.test, updatedAt: new Date(o.updated_at), cancelled: o.cancelled_at != null, prepaid: o.financial_status === 'paid',
    taxesIncluded: o.taxes_included, currency: o.currency, name,
    phone: s?.phone || c?.phone || o.phone || null, email: c?.email || o.email || null,
    shipTo: { name: s?.name || name, address: [s?.address1, s?.address2].filter(Boolean).join(', ') || null, city: s?.city || null,
      provinceCode: province, stateCode: province === null ? null : GST_STATE[province] ?? null, pincode: s?.zip?.replace(/\s/g, '') || null },
    lines: o.line_items.map((l) => ({ variantId: l.variant_id, sku: l.sku || null, title: l.title, qty: l.quantity, price: l.price,
      discount: l.total_discount, tax: l.tax_lines.map((t) => t.price) })),
  };
}

const TRANSACTION = z.object({
  id: z.union([z.string().regex(/^\d{1,20}$/), z.number().int().positive()]).transform(String),
  order_id: z.union([z.string().regex(/^\d{1,20}$/), z.number().int().positive()]).transform(String),
  kind: z.string().max(20),
  status: z.string().max(20),
  amount: money,
  currency: z.string().length(3).default('INR'),
  test: z.boolean().default(false),
  created_at: z.iso.datetime({ offset: true }).optional(),
});

/** A payment on an order (order_transactions/create; RAD-201, ADR-013 §8): `paid` is a successful sale or capture, the only
 * kinds that put money in the settlements account; an authorisation, a void or a refund is not a payment. */
export type ShopifyTransaction = { externalId: string; orderExternalId: string; paid: boolean; amount: string; currency: string; test: boolean;
  /** The moment it was taken, when the store says. */ takenAt: Date | null };

/** A transaction's figures from its webhook body; throws when it isn't one (the job treats that as refused). */
export function parseShopifyTransaction(payload: string): ShopifyTransaction {
  const t = TRANSACTION.parse(JSON.parse(payload));
  return { externalId: t.id, orderExternalId: t.order_id, paid: t.status === 'success' && (t.kind === 'sale' || t.kind === 'capture'),
    amount: t.amount, currency: t.currency, test: t.test,
    takenAt: t.created_at === undefined ? null : new Date(t.created_at) };
}

const PAYOUT = z.object({
  id: z.union([z.string().regex(/^\d{1,20}$/), z.number().int().positive()]).transform(String),
  status: z.string().max(20),
  date: z.iso.date(),
  currency: z.string().length(3).default('INR'),
  amount: z.string().regex(/^-?\d{1,12}(\.\d{1,2})?$/),
  summary: z.object({ charges_fee_amount: money.default('0'), refunds_fee_amount: money.default('0'), adjustments_fee_amount: money.default('0') }).default({
    charges_fee_amount: '0', refunds_fee_amount: '0', adjustments_fee_amount: '0' }),
});

/** A payout to the bank (RAD-201, ADR-013 §8): `net` is what the bank receives, `fees` Shopify's fees held back from it, to be summed. */
export type ShopifyPayout = { externalId: string; paid: boolean; date: string; currency: string; net: string; fees: string[] };

/** A payout's figures from its webhook body or report; throws when it isn't one. */
export function parseShopifyPayout(payload: string): ShopifyPayout {
  const p = PAYOUT.parse(JSON.parse(payload));
  return { externalId: p.id, paid: p.status === 'paid', date: p.date, currency: p.currency, net: p.amount,
    fees: [p.summary.charges_fee_amount, p.summary.refunds_fee_amount, p.summary.adjustments_fee_amount] };
}

const id = z.union([z.string().regex(/^\d{1,20}$/), z.number().int().positive()]).transform(String);
const REFUND = z.object({
  id, order_id: id,
  refund_line_items: z.array(z.object({
    quantity: z.int().positive().max(100_000).transform(String),
    subtotal: money,
    total_tax: money.default('0'),
    line_item: z.object({ variant_id: id.nullish().transform((v) => v ?? null) }),
  })).max(500).default([]),
  transactions: z.array(z.object({ kind: z.string().max(20), status: z.string().max(20), amount: money, currency: z.string().length(3).default('INR') })).max(50).default([]),
});

/** A refund (refunds/create; RAD-201, ADR-013 §8): what was refunded per line (the value before tax and its tax) and the money the
 * store sent back, one amount per successful `refund` transaction. */
export type ShopifyRefund = { externalId: string; orderExternalId: string; cash: string[]; currencies: string[];
  lines: { variantId: string | null; qty: string; subtotal: string; tax: string }[] };

/** A refund's figures from its webhook body; throws when it isn't one. */
export function parseShopifyRefund(payload: string): ShopifyRefund {
  const r = REFUND.parse(JSON.parse(payload));
  const paid = r.transactions.filter((t) => t.kind === 'refund' && t.status === 'success');
  return { externalId: r.id, orderExternalId: r.order_id, cash: paid.map((t) => t.amount),
    currencies: [...new Set(paid.map((t) => t.currency))],
    lines: r.refund_line_items.map((l) => ({ variantId: l.line_item.variant_id, qty: l.quantity, subtotal: l.subtotal, tax: l.total_tax })) };
}

