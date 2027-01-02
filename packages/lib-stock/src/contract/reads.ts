// Stock's reads for the stock screens (RAD-144), re-exported by ../contract.ts: what's on hand, item by place, and the
// serialised units with each one's trail. Under stock:read, as getOnHand is; a position's value is a stock value,
// `cost()`, masked without cost:read. Like every contract file it imports only zod, lib-common and other libraries'
// contract entries (D5).
import {
  cost, dateString, idString, listInput, listOf, LOCATION_KIND_CODES, momentString, moneyString, quantityString, searchText, sessionContract,
  UNIT_CONDITIONS, UNIT_EVENT_KINDS, UNIT_OWNERSHIPS, unitPriceString,
} from '@radcore/lib-common';
import { exportContract } from '@radcore/lib-platform/contract';
import { z } from 'zod';
import { item } from './parts.ts';

/**
 * GET /stock/positions (stock:read): what's on hand, a row per item and place holding any, by SKU then place code.
 * `search` matches the item's SKU or name. A position's value is kept by item and place, not by batch (ADR-006 §4a), so
 * each row carries its value once and its batches' quantities, "batch unknown" as a `batchId` of null.
 */
export const listStockOnHand = sessionContract('GET', '/stock/positions', 'stock:read', {
  input: listInput(z.object({ itemId: idString().optional(), locationId: idString().optional(), search: searchText().optional() })),
  output: listOf(z.object({
    ...item, unit: z.string(), locationId: idString(), locationName: z.string(), locationKind: z.enum(LOCATION_KIND_CODES),
    qty: quantityString({ signed: true }), value: cost(moneyString({ signed: true })),
    // Serialised units here that are promised to an order or a booking.
    held: quantityString(),
    batches: z.array(z.object({ batchId: idString().nullable(), batchNo: z.string().nullable(), qty: quantityString({ signed: true }) })),
  })),
});

/**
 * GET /stock/below-minimum (stock:read; D-033): the active items with less on hand than their minimum, by SKU. On hand
 * counts sellable places only, never a rejects place or a franchisee's, so an item with none anywhere is here too.
 */
export const listBelowMinimum = sessionContract('GET', '/stock/below-minimum', 'stock:read', {
  input: listInput(z.object({ search: searchText().optional() })),
  output: listOf(z.object({ ...item, unit: z.string(), qty: quantityString({ signed: true }), minQty: quantityString() })),
});

const valuationFilter = z.object({ asAt: dateString().optional(), itemId: idString().optional(), locationId: idString().optional(),
  search: searchText().optional() });

/**
 * GET /reports/stock-valuation (reports:read; RAD-160, ADR-009 §13): what's on hand as at `asAt` (today when left out),
 * a row per item and place as GET /stock/positions has them, each with its value and its average rate (value over
 * quantity to a unit price's 6 places, auditor-2 on #503; none at a quantity of 0), and the value of all the filter covers as at that day. Values and rates are
 * `cost()`, masked without cost:read. One REPEATABLE READ snapshot.
 */
export const stockValuationContract = sessionContract('GET', '/reports/stock-valuation', 'reports:read', {
  tx: { readOnly: true, isolation: 'repeatable read' },
  input: listInput(valuationFilter),
  output: listOf(listStockOnHand.output.shape.items.element.omit({ held: true }).extend({ rate: cost(unitPriceString({ signed: true })).nullable() }))
    .extend({ asAt: dateString(), totals: z.object({ value: cost(moneyString({ signed: true })) }) }),
});

const unitRow = z.object({
  id: idString(), serialNo: z.string(), chassisNo: z.string().nullable(), ...item,
  // Ours is at a place and a gone one at none; a customer's is at one only while it's in for service (`taken_in`).
  ownership: z.enum(UNIT_OWNERSHIPS), locationId: idString().nullable(), locationName: z.string().nullable(),
  condition: z.enum(UNIT_CONDITIONS), batchNo: z.string().nullable(),
  // Promised to an order line by a booking (M3-13).
  promised: z.boolean(),
  // What this unit is worth to us (D-105), masked without cost:read; none for one we never costed.
  cost: cost(moneyString()).nullable(),
});

/** GET /stock/units (stock:read): the serialised units, by serial; `search` a prefix of a serial or a chassis number.
 * `free` narrows to what a form may offer, wherever it is: ours and promised to no one, and for `booking` new or used
 * (damaged where stock.sell_damaged_units says) at an active place that sells to an order, for `ride` a demo unit. */
export const listStockUnits = sessionContract('GET', '/stock/units', 'stock:read', {
  input: listInput(z.object({ itemId: idString().optional(), locationId: idString().optional(), ownership: z.enum(UNIT_OWNERSHIPS).optional(),
    free: z.enum(['booking', 'ride']).optional(), search: z.string().trim().min(1).max(60).optional() })),
  // `customer`: whose a customer's unit is, only to who may read the sale or the job (RAD-278).
  output: listOf(unitRow.extend({ customer: z.string().nullable() })),
});

/** GET /stock/units/:id (stock:read): a unit, and its trail, oldest first: each event, where it left the unit, and its document. */
export const getStockUnit = sessionContract('GET', '/stock/units/:id', 'stock:read', {
  input: z.object({ id: idString() }),
  output: unitRow.extend({ events: z.array(z.object({
    id: idString(), kind: z.enum(UNIT_EVENT_KINDS).exclude(['revalued']) /* a price event moves nothing: the unit's `cost` says where it stands */, businessDate: dateString(), postedAt: momentString(),
    locationId: idString().nullable(), locationName: z.string().nullable(), condition: z.enum(UNIT_CONDITIONS).nullable(),
    source: z.object({ table: z.string(), id: idString() }),
    // The document's own number, null where it has none or may not be read.
    number: z.string().nullable(),
  })) }),
});

/** POST /stock/stock-valuation/exports (reports:read; ADR-009 §13): each item and place's quantity, rate and value as at
 * the date, then the total value; the rate and values written as the mask without cost:read, as on the screen. */
export const stockValuationExport = exportContract('stock.stock-valuation', 'reports:read', valuationFilter,
  ['SKU', 'Item', 'Place', 'Unit', 'Quantity', 'Rate', 'Value'], { Rate: 'cost', Value: 'cost' });

/**
 * GET /stock/movements (stock:read; D-034): an item's movements in and out, newest first, each with the quantity on hand
 * after it: at the place asked for, else in all. A revaluation moves no quantity and isn't listed. `number` is the
 * document's own, null where it has none. Values are `cost()`, masked without cost:read.
 */
export const listStockMovements = sessionContract('GET', '/stock/movements', 'stock:read', {
  tx: { readOnly: true, isolation: 'repeatable read' },
  input: listInput(z.object({ itemId: idString(), locationId: idString().optional() })),
  output: listOf(z.object({
    id: idString(), businessDate: dateString(), direction: z.enum(['in', 'out']), qty: quantityString(),
    balance: quantityString({ signed: true }), value: cost(moneyString()), locationName: z.string(),
    source: z.object({ table: z.string(), id: idString() }), number: z.string().nullable(),
    // The undoing of an earlier movement, by a cancellation.
    reversal: z.boolean(), batches: z.array(z.object({ batchNo: z.string().nullable(), qty: quantityString() })),
  })),
});
