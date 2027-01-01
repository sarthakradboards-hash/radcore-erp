// Stock's fixed lists (ADR-005 §4), imported by both the contract and the table's CHECK.
import { z } from 'zod';

/** Where stock can be (ADR-006 §4, RAD-92). `sellable` decides where a bill's price difference goes; `label` is the
 * default an admin may rename (lib-stock's location-kinds.ts). */
export const LOCATION_KINDS = {
  store: { sellable: true, label: 'Store (sales floor)' },
  stores: { sellable: true, label: 'Stores (stock room)' },
  service_bay: { sellable: true, label: 'Service bay' },
  franchisee: { sellable: true, label: 'Franchisee' },
  rejected: { sellable: false, label: 'Rejected' },
  demo: { sellable: false, label: 'Demo' },
  job_work: { sellable: false, label: 'Job work' },
  in_transit: { sellable: false, label: 'In transit' },
} as const;

export type LocationKind = keyof typeof LOCATION_KINDS;

export const locationKindLabel = () => z.string().trim().min(1, 'Enter a name').max(40);
export const LOCATION_KIND_CODES = Object.keys(LOCATION_KINDS) as [LocationKind, ...LocationKind[]];

/** Whose a unit is (ADR-006 §5, RC-027), apart from its condition and any promise,
 * so one column never answers three questions. */
export const UNIT_OWNERSHIPS = ['ours', 'customer', 'gone'] as const;
export type UnitOwnership = (typeof UNIT_OWNERSHIPS)[number];

export const UNIT_CONDITIONS = ['new', 'demo', 'used', 'damaged'] as const;
export type UnitCondition = (typeof UNIT_CONDITIONS)[number];

/** The only ways a unit changes (ADR-006 §5, RC-026): the stock movements each rides on (a CHECK holds them), and the
 * ownerships it may start from (`none`: no row yet), seeded into `unit_event_rules` too; a refused event is RA008. */
export const UNIT_EVENTS = {
  received: { movements: 'in', from: ['none', 'gone'] },
  moved: { movements: 'both', from: ['ours'] },
  reserved: { movements: 'neither', from: ['ours'] },
  released: { movements: 'neither', from: ['ours'] },
  delivered: { movements: 'out', from: ['ours'] },
  delivery_returned: { movements: 'in', from: ['customer'] },
  returned: { movements: 'in', from: ['customer'] },
  returned_to_supplier: { movements: 'out', from: ['ours'] },
  sent_to_job_work: { movements: 'both', from: ['ours'] },
  received_from_job_work: { movements: 'both', from: ['ours'] },
  condition_changed: { movements: 'neither', from: ['ours', 'customer'] },
  chassis_recorded: { movements: 'neither', from: ['ours'] },
  taken_in: { movements: 'neither', from: ['none', 'customer'] },
  handed_back: { movements: 'neither', from: ['customer'] },
  scrapped: { movements: 'out', from: ['ours'] },
  // A bill's price difference or freight on a unit (D-105): it rides on a `revalue` movement, no in or out.
  revalued: { movements: 'neither', from: ['ours'] },
} as const satisfies Record<string, { movements: 'both' | 'in' | 'out' | 'neither'; from: readonly (UnitOwnership | 'none')[] }>;

export type UnitEventKind = keyof typeof UNIT_EVENTS;
export const UNIT_EVENT_KINDS = Object.keys(UNIT_EVENTS) as [UnitEventKind, ...UnitEventKind[]];
