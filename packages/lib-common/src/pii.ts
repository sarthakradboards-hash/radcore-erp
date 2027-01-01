// Personal data (ADR-001 §7a, ADR-005 §7c, RAD-40): the handler masks a pii() field inside a piiRecord for a principal
// without the key, and logs each record shown unmasked. Pure, so the browser shares isMasked.
import { z } from 'zod';

/** How a field is masked: whole, keeping an identifier's last 4, pay (pay:read only, D-20), or a cost (cost:read only,
 * RAD-89: not personal data, so no record and no look). */
export type PiiKind = 'whole' | 'last4' | 'pay' | 'cost';
export type Masked = { masked: string };

const maskShape = () => z.object({ masked: z.string() }).strict();
const masked = maskShape();
// One mask schema per kind: zod's copies keep a union's options, so a field is known by its mask anywhere (the auditor
// on #156).
const MASKS: Readonly<Record<PiiKind, z.ZodType>> = { whole: maskShape(), last4: maskShape(), pay: maskShape(), cost: maskShape() };
const MASK_KINDS = new Map<z.ZodType, PiiKind>(Object.entries(MASKS).map(([k, s]) => [s, k as PiiKind]));
// Always six bullets, so the mask gives no length away.
const BULLETS = '••••••';
/** Whether this request may be shown a kind, given the record's own `seenWith` key (RAD-90). The handler's mask and
 * every service (`ctx.shows`) ask the same, so they can't disagree (the auditor on #166). An indirect request
 * (ADR-005 §7c) is shown nothing. */
export type Sight = (kind: PiiKind, seenWith?: string | readonly string[]) => boolean;
export const sightOf = (permissions: readonly string[], direct = true): Sight => (kind, seenWith) =>
  direct && (kind === 'pay' ? permissions.includes('pay:read') : kind === 'cost' ? permissions.includes('cost:read')
    : permissions.includes('pii:read') || (seenWith !== undefined && [seenWith].flat().some((k) => permissions.includes(k))));

/** One key, or a key by what the record is: each value of its array `field` names one, and holding any of those shows the
 * record (RAD-278 D-110: a party who is both customer and supplier). */
export type SeenWith = string | { field: string; keys: Readonly<Record<string, string>> };
/** The keys a `seenWith` can ask for. */
export const seenWithKeys = (s: SeenWith): string[] => (typeof s === 'string' ? [s] : Object.values(s.keys));
const keysFor = (s: SeenWith, record: Record<string, unknown>): string | string[] =>
  (typeof s === 'string' ? s : (record[s.field] as string[]).map((v) => s.keys[v]).filter((k): k is string => k !== undefined));

export const piiRecords = z.registry<{ table: string; seenWith?: SeenWith }>();

/** An output field holding personal data, or `{ masked }`, inside a piiRecord. Never an input: edits patch. */
export function pii<T extends z.ZodType = z.ZodString>(schema?: T, kind: PiiKind = 'whole') {
  return z.union([(schema ?? z.string()) as T, MASKS[kind] as typeof masked]);
}
/** A cost (RAD-89), or `{ masked }` without cost:read: anywhere in an answer, and it logs no look. */
// Typed by its value, not its schema: a schema-typed signature ran lint's D7 type walk out of memory.
export function cost<O extends string | null, I extends string | null = O>(schema: z.ZodType<O, I>): z.ZodType<O | Masked, I | Masked> {
  return z.union([schema, MASKS.cost as typeof masked]);
}
/** An object schema holding pii() fields, with an `id`, and its table. `seenWith` is one more key that shows this
 * record's own whole and last4 fields, never a nested record's or pay (RAD-90). */
export function piiRecord<S extends z.ZodRawShape & { id: z.ZodType }>(table: string, schema: z.ZodObject<S>,
  { seenWith }: { seenWith?: SeenWith } = {}): z.ZodObject<S> {
  if (!/^[a-z][a-z0-9_]*$/.test(table)) throw new TypeError(`piiRecord: ${table} isn't a table's name`);
  const wrong = seenWith === undefined ? undefined : seenWithKeys(seenWith).find((k) => !/^[a-z][a-z0-9_]*:[a-z][a-z0-9_]*$/.test(k));
  if (wrong !== undefined) throw new TypeError(`piiRecord: ${wrong} isn't a permission key`);
  piiRecords.add(schema as z.ZodType, { table, ...(seenWith === undefined ? {} : { seenWith }) });
  return schema;
}
export const isMasked = (value: unknown): value is Masked => masked.safeParse(value).success;

/** `last4` keeps the last 4 of a value with at least 8 ("••••••3210"). */
export function maskOf(value: unknown, kind: PiiKind): Masked {
  const chars = [...String(value)];
  return { masked: kind === 'last4' && chars.length >= 8 ? BULLETS + chars.slice(-4).join('') : BULLETS };
}

export type PiiPlan = { kind: PiiKind } | { fields: Readonly<Record<string, PiiPlan>>; table?: string; seenWith?: SeenWith }
  | { each: PiiPlan };

const kindOf = (s: z.ZodType): PiiKind | undefined =>
  s instanceof z.ZodUnion ? (s.options as z.ZodType[]).map((o) => MASK_KINDS.get(o)).find((k) => k !== undefined) : undefined;

// Every schema a schema holds: zod keeps them on its def, and a lazy behind its getter.
function children(s: z.ZodType): z.ZodType[] {
  if (s instanceof z.ZodLazy) return [s.unwrap() as z.ZodType];
  const def: object = s._zod.def;
  return Object.values(def).flatMap((v: unknown) => {
    if (v instanceof z.ZodType) return [v];
    const many: unknown[] = Array.isArray(v) ? v : v !== null && typeof v === 'object' ? Object.values(v) : [];
    return many.filter((c): c is z.ZodType => c instanceof z.ZodType);
  });
}
// A def can point back at its own schema (a lazy, a clone's parent), so each schema is visited once.
function holdsPii(s: z.ZodType, seen = new Set<z.ZodType>()): boolean {
  if (seen.has(s)) return false;
  seen.add(s);
  return kindOf(s) !== undefined || children(s).some((c) => holdsPii(c, seen));
}

function merge(a: PiiPlan, b: PiiPlan): PiiPlan {
  if ('fields' in a && 'fields' in b) {
    if (a.table !== b.table || a.seenWith !== b.seenWith) {
      throw new TypeError('a union of records from different tables, or seen with different keys, can\'t be logged');
    }
    const fields: Record<string, PiiPlan> = { ...a.fields };
    for (const [k, p] of Object.entries(b.fields)) fields[k] = fields[k] === undefined ? p : merge(fields[k], p);
    return { fields, ...(a.table === undefined ? {} : { table: a.table }), ...(a.seenWith === undefined ? {} : { seenWith: a.seenWith }) };
  }
  if ('each' in a && 'each' in b) return { each: merge(a.each, b.each) };
  if ('kind' in a && 'kind' in b && a.kind === b.kind) return a;
  throw new TypeError('a union whose options hold pii() at the same place in different shapes can\'t be masked');
}

function planOf(schema: z.ZodType, inRecord: boolean): PiiPlan | null {
  const kind = kindOf(schema);
  if (kind !== undefined) {
    if (!inRecord && kind !== 'cost') throw new TypeError('a pii() field sits outside any piiRecord, so its look has no table to log under');
    return { kind };
  }
  if (!holdsPii(schema)) return null;
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable || schema instanceof z.ZodReadonly
    || schema instanceof z.ZodDefault || schema instanceof z.ZodPrefault || schema instanceof z.ZodNonOptional
    || schema instanceof z.ZodCatch) return planOf(schema.unwrap() as z.ZodType, inRecord);
  if (schema instanceof z.ZodArray) return { each: planOf(schema.element as z.ZodType, inRecord) as PiiPlan };
  if (schema instanceof z.ZodObject) {
    const record = piiRecords.get(schema);
    const table = record?.table;
    const shape = schema.shape as Record<string, z.ZodType>;
    if (table !== undefined && shape['id'] === undefined) throw new TypeError(`a piiRecord of ${table} has no id`);
    const fields: Record<string, PiiPlan> = {};
    for (const [k, s] of Object.entries(shape)) {
      const p = planOf(s, inRecord || table !== undefined);
      if (p !== null) fields[k] = p;
    }
    return { fields, ...(table === undefined ? {} : { table }), ...(record?.seenWith === undefined ? {} : { seenWith: record.seenWith }) };
  }
  if (schema instanceof z.ZodUnion) {
    return (schema.options as z.ZodType[]).map((o) => planOf(o, inRecord)).filter((p): p is PiiPlan => p !== null).reduce(merge);
  }
  throw new TypeError(`a pii() field under a ${schema._zod.def.type} can't be masked: use an object or an array`);
}
/** The output's pii() fields, or null. Refuses what it can't follow, so no field goes unmasked or unlogged. */
export const piiPlan = (schema: z.ZodType): PiiPlan | null => planOf(schema, false);

/** A record shown with at least one unmasked pii() value. */
export type Look = { table: string; id: string };
type Record_ = { table: string; id: unknown; seenWith?: string | string[] } | undefined;
function walk(plan: PiiPlan, value: unknown, may: Sight, record: Record_, looks: Map<string, Look>): unknown {
  if (value === null || value === undefined) return value;
  if ('kind' in plan) {
    if (isMasked(value)) return value;
    if (!may(plan.kind, record?.seenWith)) return maskOf(value, plan.kind);
    if (plan.kind === 'cost') return value;
    // The output check has run, so a piiRecord's id is there; a non-string one can't be logged.
    if (record === undefined || typeof record.id !== 'string') throw new TypeError('an unmasked pii() value has no record id to log');
    looks.set(`${record.table}\u0000${record.id}`, { table: record.table, id: record.id });
    return value;
  }
  if ('each' in plan) return Array.isArray(value) ? value.map((v) => walk(plan.each, v, may, record, looks)) : value;
  if (typeof value !== 'object' || Array.isArray(value)) return value;
  const object = value as Record<string, unknown>;
  // The nearest record holds the look and its own key: a customer in an order is a look at the customer.
  const here: Record_ = plan.table === undefined ? record
    : { table: plan.table, id: object['id'], ...(plan.seenWith === undefined ? {} : { seenWith: keysFor(plan.seenWith, object) }) };
  const out = { ...object };
  for (const [k, p] of Object.entries(plan.fields)) if (k in out) out[k] = walk(p, out[k], may, here, looks);
  return out;
}

/** The output as this request may see it, and the distinct records it showed unmasked (ADR-005 §7c). */
export function maskOutput(plan: PiiPlan, value: unknown, sight: Sight): { value: unknown; looks: Look[] } {
  const looks = new Map<string, Look>();
  const shown = walk(plan, value, sight, undefined, looks);
  return { value: shown, looks: [...looks.values()] };
}

/** Where an input string starts with the mask's six bullets, or null: a write refuses it (ADR-001 §7a). */
export function maskedInputPath(value: unknown, path: (string | number)[] = []): (string | number)[] | null {
  if (typeof value === 'string') return value.startsWith(BULLETS) ? path : null;
  if (typeof value !== 'object' || value === null) return null;
  for (const [k, v] of Array.isArray(value) ? value.entries() : Object.entries(value)) {
    const found = maskedInputPath(v, [...path, k]);
    if (found !== null) return found;
  }
  return null;
}

/** 13 to 19 digits, less spaces, dashes and dots, passing Luhn: a payment reference refuses it (Sarthak on RAD-115). */
export function looksLikeCardNumber(text: string): boolean {
  const digits = text.replace(/[\s.-]/g, '');
  if (!/^[0-9]{13,19}$/.test(digits)) return false;
  let sum = 0;
  for (const [i, ch] of [...digits].toReversed().entries()) {
    const d = Number(ch) * (i % 2 === 1 ? 2 : 1);
    sum += d > 9 ? d - 9 : d;
  }
  return sum % 10 === 0;
}
