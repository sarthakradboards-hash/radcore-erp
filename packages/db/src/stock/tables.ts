// lib-stock's tables (ADR-001 §3, §5): items (RAD-89), locations (RAD-92), the stock ledger (RAD-93, ADR-006 §4, §4a)
// and units by serial (RAD-94, §5). SQL zone (ADR-002 §3): `sql` only as a CHECK's argument or a generated column.
import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, primaryKey, smallint, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { boundedText, id, ledgerDates, money, qty, radcoreTable, trigramIndex, unitPrice } from '../columns.ts';
import { financialYears, parties } from '../accounts/tables.ts';
import { files } from '../platform/tables.ts';

/** Units of measure (M2-10, RAD-89): GST's UQCs, seeded, each with its decimals: a count has none (RC-162). */
export const unitsOfMeasure = radcoreTable('units_of_measure', {
  code: text().primaryKey(),
  name: boundedText({ max: 60 }).notNull(),
  decimals: smallint().notNull(),
}, (t) => [
  check('ck_units_of_measure_code', sql`${t.code} ~ '^[A-Z]{3}$'`),
  check('ck_units_of_measure_decimals', sql`${t.decimals} between 0 and 3`),
]);

/** Item categories (M2-10): a flat list. */
export const itemCategories = radcoreTable('item_categories', {
  id: id(),
  name: boundedText({ max: 80 }).notNull(),
  nameKey: text().notNull().generatedAlwaysAs(sql`lower(btrim(regexp_replace(name, '[[:space:]]+', ' ', 'g')))`),
}, (t) => [uniqueIndex('ux_item_categories_name_key').on(t.nameKey)]);

/** Items (M2-10, RAD-89). Its GST rate is lib-gst's, by date (M2-12). `has_chassis` (D-15, ADR-006 §5) marks vehicles.
 * Batches are on every item's movements (M2-05), so there is no batch flag. Switched off, never deleted (ADR-005 §3). */
export const items = radcoreTable('items', {
  id: id(),
  sku: text().notNull(),
  skuKey: text().notNull().generatedAlwaysAs(sql`upper(sku)`),
  name: boundedText({ max: 200 }).notNull(),
  categoryId: uuid().notNull().references(() => itemCategories.id, { onDelete: 'restrict' }),
  hsn: text().notNull(),
  unit: text().notNull().references(() => unitsOfMeasure.code, { onDelete: 'restrict' }),
  barcode: text(),
  // Unique whatever its case, like an SKU (RAD-89).
  barcodeKey: text().generatedAlwaysAs(sql`upper(barcode)`),
  serialised: boolean().notNull().default(false),
  hasChassis: boolean().notNull().default(false),
  active: boolean().notNull().default(true),
  // False for a service item (labour, the service charge): its delivery lines move no stock (ADR-011 §6).
  stocked: boolean().notNull().default(true),
  // A cost (RAD-89, ADR-001 §7a), and stock valuation's fallback (ADR-006 §4).
  purchasePrice: unitPrice(),
  // One unit's weight, to share a shipment's freight by (D-001). Null until someone says it.
  weightKg: qty({ line: true }),
  // Below this on hand at sellable places, the item is short (D-033); null = not watched.
  minQty: qty(),
}, (t) => [
  uniqueIndex('ux_items_sku_key').on(t.skuKey),
  uniqueIndex('ux_items_barcode_key').on(t.barcodeKey),
  index('ix_items_category_id').on(t.categoryId),
  index('ix_items_unit').on(t.unit),
  trigramIndex('ix_items_name_trgm', t.name),
  check('ck_items_sku', sql`${t.sku} ~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$'`),
  check('ck_items_hsn', sql`${t.hsn} ~ '^[0-9]{4}([0-9]{2}){0,2}$'`),
  check('ck_items_barcode', sql`${t.barcode} ~ '^[!-~]{1,48}$'`),
  check('ck_items_chassis', sql`not ${t.hasChassis} or ${t.serialised}`),
]);

/** An item's pictures (RAD-89; ADR-004 §2), at most 8, in `position` order. */
export const itemPictures = radcoreTable('item_pictures', {
  fileId: uuid().primaryKey().references(() => files.id, { onDelete: 'restrict' }),
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  position: smallint().notNull(),
}, (t) => [
  uniqueIndex('ux_item_pictures_item_position').on(t.itemId, t.position),
  check('ck_item_pictures_position', sql`${t.position} between 0 and 7`),
]);

/** A place stock can be, of lib-common's LOCATION_KINDS (ADR-005 §4). Switched off, never deleted (ADR-005 §3, D-12). */
export const locations = radcoreTable('locations', {
  id: id(),
  code: boundedText({ max: 20 }).notNull(),
  name: boundedText({ max: 120 }).notNull(),
  kind: text().notNull(),
  active: boolean().notNull().default(true),
  codeKey: text().notNull().generatedAlwaysAs(sql`upper(btrim(code))`),
  // A job worker's own place (ADR-008 §11, RAD-142), one each.
  partyId: uuid().references(() => parties.id, { onDelete: 'restrict' }),
}, (t) => [
  // LOCATION_KINDS' codes, written out because L1 allows only a plain `sql` here; tables.test.ts holds the two equal.
  check('ck_locations_kind',
    sql`${t.kind} in ('store', 'stores', 'service_bay', 'franchisee', 'rejected', 'demo', 'job_work', 'in_transit')`),
  uniqueIndex('ux_locations_code_key').on(t.codeKey),
  index('ix_locations_kind').on(t.kind),
  check('ck_locations_job_worker', sql`(${t.kind} = 'job_work') = (${t.partyId} is not null)`),
  uniqueIndex('ux_locations_party').on(t.partyId),
]);

/** The stock ledger (ADR-006 §4, RAD-93), append-only (ADR-005 §7): `revalue` carries a signed value only. What's on
 * hand is a sum, never stored. A cancellation's mirror names the movement it undoes, once. */
export const stockMovements = radcoreTable('stock_movements', {
  id: id(),
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  locationId: uuid().notNull().references(() => locations.id, { onDelete: 'restrict' }),
  sourceTable: text().notNull(),
  sourceId: uuid().notNull(),
  sourceLineId: uuid(),
  direction: text().notNull(),
  qty: qty().notNull(),
  value: money({ signed: true }).notNull(),
  rate: unitPrice(),
  ...ledgerDates(),
  reversesMovementId: uuid(),
}, (t) => [
  foreignKey({ name: 'fk_stock_movements_fy_start', columns: [t.fyStart], foreignColumns: [financialYears.start] }),
  index('ix_stock_movements_fy_start').on(t.fyStart),
  check('ck_stock_movements_direction', sql`${t.direction} in ('in', 'out', 'revalue')`),
  check('ck_stock_movements_revalue_qty', sql`(${t.direction} = 'revalue') = (${t.qty} = 0)`),
  check('ck_stock_movements_value_sign', sql`${t.direction} = 'revalue' or ${t.value} >= 0`),
  check('ck_stock_movements_rate_in', sql`${t.rate} is null or ${t.direction} = 'in'`),
  check('ck_stock_movements_source_table', sql`${t.sourceTable} ~ '^[a-z][a-z0-9_]*$'`),
  foreignKey({ name: 'fk_stock_movements_reverses', columns: [t.reversesMovementId], foreignColumns: [t.id] }),
  uniqueIndex('ux_stock_movements_reverses').on(t.reversesMovementId),
  // For the composite keys of batch rows (same item) and unit events (an `out` movement is an out, §5).
  unique('ux_stock_movements_id_item').on(t.id, t.itemId),
  unique('ux_stock_movements_id_direction').on(t.id, t.direction),
  index('ix_stock_movements_item_location').on(t.itemId, t.locationId),
  index('ix_stock_movements_location').on(t.locationId),
  index('ix_stock_movements_source').on(t.sourceTable, t.sourceId),
]);

/** The stock lock (ADR-006 §1, RC-053): taken FOR UPDATE by every posting in (item_id, location_id) order, never the
 * item row (that would block every insert referencing it). Created by `INSERT … ON CONFLICT DO NOTHING`, then locked. */
export const stockPositions = radcoreTable('stock_positions', {
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  locationId: uuid().notNull().references(() => locations.id, { onDelete: 'restrict' }),
}, (t) => [
  primaryKey({ name: 'pk_stock_positions', columns: [t.itemId, t.locationId] }),
  index('ix_stock_positions_location').on(t.locationId),
]);

/** A batch (ADR-006 §4a, D-15, RC-028), append-only: "B-17" and "b17" are one batch; two suppliers' are two. That the
 * party supplies is the receipt's check, not a key's: a party's kinds can change. */
export const batches = radcoreTable('batches', {
  id: id(),
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  supplierId: uuid().references(() => parties.id, { onDelete: 'restrict' }),
  batchNo: boundedText({ max: 40 }).notNull(),
  batchKey: text().notNull().generatedAlwaysAs(sql`upper(regexp_replace(batch_no, '[[:space:]-]', '', 'g'))`),
}, (t) => [
  index('ix_batches_supplier').on(t.supplierId),
  unique('ux_batches_item_supplier_key').on(t.itemId, t.supplierId, t.batchKey).nullsNotDistinct(),
  unique('ux_batches_id_item').on(t.id, t.itemId),
]);

/** A movement's quantity by batch (ADR-006 §4a), append-only; null is "batch unknown" (negative stock). */
export const stockMovementBatches = radcoreTable('stock_movement_batches', {
  id: id(),
  movementId: uuid().notNull(),
  itemId: uuid().notNull(),
  batchId: uuid(),
  qty: qty({ line: true }).notNull(),
}, (t) => [
  foreignKey({ name: 'fk_stock_movement_batches_movement', columns: [t.movementId, t.itemId],
    foreignColumns: [stockMovements.id, stockMovements.itemId] }),
  foreignKey({ name: 'fk_stock_movement_batches_batch', columns: [t.batchId, t.itemId], foreignColumns: [batches.id, batches.itemId] }),
  unique('ux_stock_movement_batches_movement_batch').on(t.movementId, t.batchId).nullsNotDistinct(),
  index('ix_stock_movement_batches_movement_item').on(t.movementId, t.itemId),
  index('ix_stock_movement_batches_batch').on(t.batchId, t.itemId),
]);

/** A serialised unit as it stands now (ADR-006 §5, RC-026, RC-027), on one shelf at most. Only `unit_events`' trigger
 * writes it (the runtime login can't). A chassis number names one vehicle across every item.
 * shortcut: `promised_to` and `sale_line_id` name order and delivery lines, which M3 adds; until then they're plain ids. */
export const units = radcoreTable('units', {
  id: id(),
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  serialNo: boundedText({ max: 60 }).notNull(),
  serialKey: text().notNull().generatedAlwaysAs(sql`upper(regexp_replace(serial_no, '[[:space:]]', '', 'g'))`),
  ownership: text().notNull(),
  condition: text().notNull(),
  promisedTo: uuid(),
  locationId: uuid().references(() => locations.id, { onDelete: 'restrict' }),
  saleLineId: uuid(),
  batchId: uuid(),
  chassisNo: boundedText({ max: 40 }),
  chassisKey: text().generatedAlwaysAs(sql`upper(regexp_replace(chassis_no, '[[:space:]-]', '', 'g'))`),
  // What it's worth now (ADR-006 §4, D-105): only the events' trigger writes it.
  cost: money(),
}, (t) => [
  unique('ux_units_item_serial').on(t.itemId, t.serialKey),
  // Printable ASCII, so the engine's serialKey and the database's agree and its locks find every unit.
  check('ck_units_serial', sql`${t.serialNo} ~ '^[ -~]*[!-~][ -~]*$'`),
  uniqueIndex('ux_units_chassis').on(t.chassisKey),
  unique('ux_units_id_item').on(t.id, t.itemId),
  foreignKey({ name: 'fk_units_batch', columns: [t.batchId, t.itemId], foreignColumns: [batches.id, batches.itemId] }),
  index('ix_units_batch').on(t.batchId, t.itemId),
  index('ix_units_location').on(t.locationId),
  // lib-common's lists, written out because L1 allows only a plain `sql` here; tools/units-lists.test.ts holds them equal.
  check('ck_units_ownership', sql`${t.ownership} in ('ours', 'customer', 'gone')`),
  check('ck_units_condition', sql`${t.condition} in ('new', 'demo', 'used', 'damaged')`),
  check('ck_units_where', sql`(${t.ownership} <> 'ours' or ${t.locationId} is not null)
    and (${t.ownership} <> 'gone' or ${t.locationId} is null)`),
  check('ck_units_sale', sql`${t.saleLineId} is null or ${t.ownership} = 'customer'`),
  check('ck_units_promise', sql`${t.promisedTo} is null or ${t.ownership} = 'ours'`),
]);

/** Which unit events may start from which ownership (ADR-006 §5; `none`: no row yet): lib-common's UNIT_EVENTS, seeded. */
export const unitEventRules = radcoreTable('unit_event_rules', {
  kind: text().notNull(),
  fromOwnership: text().notNull(),
}, (t) => [primaryKey({ name: 'pk_unit_event_rules', columns: [t.kind, t.fromOwnership] })]);

/** Every change to a unit (ADR-006 §5), append-only: a trigger checks it against `unit_event_rules` and applies it to
 * `units` (RA008). Its movements are held to their direction by a constant generated column. At commit, a serialised
 * item's movement has one event per unit, per batch row (RA007). */
export const unitEvents = radcoreTable('unit_events', {
  id: id(),
  // Set by the trigger; the CHECK holds it set.
  unitId: uuid(),
  itemId: uuid().notNull().references(() => items.id, { onDelete: 'restrict' }),
  serialNo: boundedText({ max: 60 }).notNull(),
  kind: text().notNull(),
  sourceTable: text().notNull(),
  sourceId: uuid().notNull(),
  ...ledgerDates(),
  outMovementId: uuid(),
  outDirection: text().notNull().generatedAlwaysAs(sql`'out'`),
  inMovementId: uuid(),
  inDirection: text().notNull().generatedAlwaysAs(sql`'in'`),
  // Where the unit is after it: the in movement's location, a service bay for `taken_in`, else unchanged.
  locationId: uuid().references(() => locations.id, { onDelete: 'restrict' }),
  condition: text(),
  promisedTo: uuid(),
  saleLineId: uuid(),
  batchId: uuid(),
  chassisNo: boundedText({ max: 40 }),
  // RAD-36: `chassis_recorded` needs one (recordChangeReason).
  reasonId: uuid(),
  // What it moved at, or, on `revalued`, what was added to its cost (§4, D-105), with the revalue movement that did.
  value: money({ signed: true }),
  revalueMovementId: uuid(),
  revalueDirection: text().notNull().generatedAlwaysAs(sql`'revalue'`),
}, (t) => [
  foreignKey({ name: 'fk_unit_events_unit', columns: [t.unitId, t.itemId], foreignColumns: [units.id, units.itemId] }),
  foreignKey({ name: 'fk_unit_events_out', columns: [t.outMovementId, t.outDirection],
    foreignColumns: [stockMovements.id, stockMovements.direction] }),
  foreignKey({ name: 'fk_unit_events_in', columns: [t.inMovementId, t.inDirection],
    foreignColumns: [stockMovements.id, stockMovements.direction] }),
  foreignKey({ name: 'fk_unit_events_revalue', columns: [t.revalueMovementId, t.revalueDirection],
    foreignColumns: [stockMovements.id, stockMovements.direction] }),
  index('ix_unit_events_revalue').on(t.revalueMovementId, t.revalueDirection),
  foreignKey({ name: 'fk_unit_events_batch', columns: [t.batchId, t.itemId], foreignColumns: [batches.id, batches.itemId] }),
  foreignKey({ name: 'fk_unit_events_fy_start', columns: [t.fyStart], foreignColumns: [financialYears.start] }),
  index('ix_unit_events_unit').on(t.unitId, t.itemId),
  index('ix_unit_events_out').on(t.outMovementId, t.outDirection),
  index('ix_unit_events_in').on(t.inMovementId, t.inDirection),
  index('ix_unit_events_batch').on(t.batchId, t.itemId),
  index('ix_unit_events_location').on(t.locationId),
  index('ix_unit_events_fy_start').on(t.fyStart),
  index('ix_unit_events_item').on(t.itemId),
  index('ix_unit_events_source').on(t.sourceTable, t.sourceId),
  // lib-common's UNIT_EVENTS, written out (L1); tools/units-lists.test.ts holds the kinds and their movements equal.
  check('ck_unit_events_kind', sql`${t.kind} in ('received', 'moved', 'reserved', 'released', 'delivered',
    'delivery_returned', 'returned', 'returned_to_supplier', 'sent_to_job_work', 'received_from_job_work',
    'condition_changed', 'chassis_recorded', 'taken_in', 'handed_back', 'scrapped', 'revalued')`),
  check('ck_unit_events_condition', sql`${t.condition} is null or ${t.condition} in ('new', 'demo', 'used', 'damaged')`),
  check('ck_unit_events_source_table', sql`${t.sourceTable} ~ '^[a-z][a-z0-9_]*$'`),
  check('ck_unit_events_serial', sql`${t.serialNo} ~ '^[ -~]*[!-~][ -~]*$'`),
  check('ck_unit_events_movements', sql`case
    when ${t.kind} in ('moved', 'sent_to_job_work', 'received_from_job_work') then ${t.outMovementId} is not null and ${t.inMovementId} is not null
    when ${t.kind} in ('received', 'delivery_returned', 'returned') then ${t.outMovementId} is null and ${t.inMovementId} is not null
    when ${t.kind} in ('delivered', 'returned_to_supplier', 'scrapped') then ${t.outMovementId} is not null and ${t.inMovementId} is null
    else ${t.outMovementId} is null and ${t.inMovementId} is null end`),
  check('ck_unit_events_revalue', sql`(${t.kind} = 'revalued') = (${t.revalueMovementId} is not null)`),
  check('ck_unit_events_reason', sql`${t.kind} <> 'chassis_recorded' or ${t.reasonId} is not null`),
  check('ck_unit_events_unit', sql`${t.unitId} is not null`),
]);
