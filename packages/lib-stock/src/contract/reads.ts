// Stock's reads for the stock screens (RAD-144), re-exported by ../contract.ts: what's on hand, item by place, and the
// serialised units with each one's trail. Under stock:read, as getOnHand is; a position's value is a stock value,
// `cost()`, masked without cost:read. Like every contract file it imports only zod, lib-common and other libraries'
// contract entries (D5).
import {
  cost, dateString, defineContract, idString, listInput, listOf, LOCATION_KIND_CODES, momentString, moneyString, quantityString, searchText,
  UNIT_CONDITIONS, UNIT_EVENT_KINDS, UNIT_OWNERSHIPS, unitPriceString,
} from '@radcore/lib-common';
import { exportContract } from '@radcore/lib-platform/contract';
import { z } from 'zod';

const read = { readOnly: true, isolation: 'read committed' } as const;
const item = { itemId: idString(), sku: z.string(), name: z.string() };

/**
 * GET /stock/positions (stock:read): what's on hand, a row per item and place holding any, by SKU then place code.
 * `search` matches the item's SKU or name. A position's value is kept by item and place, not by batch (ADR-006 §4a), so
 * each row carries its value once and its batches' quantities, "batch unknown" as a `batchId` of null.
 */
export const listStockOnHand = defineContract({
  method: 'GET', path: '/stock/positions', auth: 'session', perm: 'stock:read', tx: read,
  input: listInput(z.object({ itemId: idString().optional(), locationId: idString().optional(), search: searchText().optional() })),
  output: listOf(z.object({
    ...item, unit: z.string(), locationId: idString(), locationName: z.string(), locationKind: z.enum(LOCATION_KIND_CODES),
    qty: quantityString({ signed: true }), value: cost(moneyString({ signed: true })),
    batches: z.array(z.object({ batchId: idString().nullable(), batchNo: z.string().nullable(), qty: quantityString({ signed: true }) })),
  })),
});

const valuationFilter = z.object({ asAt: dateString().optional(), itemId: idString().optional(), locationId: idString().optional(),
  search: searchText().optional() });

/**
 * GET /reports/stock-valuation (reports:read; RAD-160, ADR-009 §13): what's on hand as at `asAt` (today when left out),
 * a row per item and place as GET /stock/positions has them, each with its value and its average rate (value over
 * quantity to a unit price's 6 places, auditor-2 on #503; none at a quantity of 0), and the value of all the filter covers as at that day. Values and rates are
 * `cost()`, masked without cost:read. One REPEATABLE READ snapshot.
 */
export const stockValuationContract = defineContract({
  method: 'GET', path: '/reports/stock-valuation', auth: 'session', perm: 'reports:read', tx: { readOnly: true, isolation: 'repeatable read' },
  input: listInput(valuationFilter),
  output: listOf(listStockOnHand.output.shape.items.element.extend({ rate: cost(unitPriceString({ signed: true })).nullable() }))
    .extend({ asAt: dateString(), totals: z.object({ value: cost(moneyString({ signed: true })) }) }),
});

const unitRow = z.object({
  id: idString(), serialNo: z.string(), chassisNo: z.string().nullable(), ...item,
  // Ours is at a place and a gone one at none; a customer's is at one only while it's in for service (`taken_in`).
  ownership: z.enum(UNIT_OWNERSHIPS), locationId: idString().nullable(), locationName: z.string().nullable(),
  condition: z.enum(UNIT_CONDITIONS), batchNo: z.string().nullable(),
  // Promised to an order line by a booking (M3-13).
  promised: z.boolean(),
});

/** GET /stock/units (stock:read): the serialised units, by serial; `search` a prefix of a serial or a chassis number. */
export const listStockUnits = defineContract({
  method: 'GET', path: '/stock/units', auth: 'session', perm: 'stock:read', tx: read,
  input: listInput(z.object({ itemId: idString().optional(), locationId: idString().optional(), ownership: z.enum(UNIT_OWNERSHIPS).optional(),
    search: z.string().trim().min(1).max(60).optional() })),
  output: listOf(unitRow),
});

/** GET /stock/units/:id (stock:read): a unit, and its trail, oldest first: each event, where it left the unit, and its document. */
export const getStockUnit = defineContract({
  method: 'GET', path: '/stock/units/:id', auth: 'session', perm: 'stock:read', tx: read,
  input: z.object({ id: idString() }),
  output: unitRow.extend({ events: z.array(z.object({
    id: idString(), kind: z.enum(UNIT_EVENT_KINDS), businessDate: dateString(), postedAt: momentString(),
    locationId: idString().nullable(), locationName: z.string().nullable(), condition: z.enum(UNIT_CONDITIONS).nullable(),
    source: z.object({ table: z.string(), id: idString() }),
  })) }),
});

/** POST /stock/stock-valuation/exports (reports:read; ADR-009 §13): each item and place's quantity, rate and value as at
 * the date, then the total value; the rate and values written as the mask without cost:read, as on the screen. */
export const stockValuationExport = exportContract('stock.stock-valuation', 'reports:read', valuationFilter,
  ['SKU', 'Item', 'Place', 'Unit', 'Quantity', 'Rate', 'Value'], { Rate: 'cost', Value: 'cost' });
