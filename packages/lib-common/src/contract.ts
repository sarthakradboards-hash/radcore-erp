// Route contracts (M1-04, ADR-001 §6, §7, §7a): a route declared once, as data, read by the handler, the web client
// and the permission manifest. requestFor and readInput live together so a request can't be encoded two ways.
import { z } from 'zod';
import { dateString } from './dates.ts';

/** ADR-001 §7a: the platform's error codes and their HTTP status. A contract adds its own, answered as 422. */
export const PLATFORM_ERRORS = {
  invalid_input: 400, idempotency_key_required: 400, signed_out: 401, forbidden: 403, not_found: 404,
  conflict: 409, idempotency_mismatch: 409, answer_not_kept: 409, rate_limited: 429, account_locked: 429, server_error: 500,
  // The Vercel test copy runs no worker, so anything that queues a job is refused there, plainly (RAD-175, ADR-004 §7).
  needs_worker: 422,
} as const;
export type PlatformErrorCode = keyof typeof PLATFORM_ERRORS;
export const BUSINESS_RULE_STATUS = 422;

const issue = z.object({ path: z.array(z.union([z.string(), z.number()])), code: z.string(), message: z.string() });
/** The codes that say how long to wait before a retry (RAD-61); the response's Retry-After header holds the same. */
export const RETRY_AFTER_CODES: readonly string[] = ['rate_limited', 'account_locked'];
/** Every failure's shape (ADR-001 §7a). `retryAfterSeconds` is whole seconds, only on the RETRY_AFTER_CODES. */
export const errorEnvelope = z.object({
  code: z.string(), message: z.string(), issues: z.array(issue), requestId: z.string(),
  retryAfterSeconds: z.number().int().positive().optional(),
}).refine((e) => e.retryAfterSeconds === undefined || RETRY_AFTER_CODES.includes(e.code),
  { message: 'Only rate_limited and account_locked say when to retry', path: ['retryAfterSeconds'] });
export type Issue = z.infer<typeof issue>;
export type ErrorEnvelope<C extends string = string> = Omit<z.infer<typeof errorEnvelope>, 'code'> & { code: C };

/** The most rows one page may ask for (ADR-002 §4, RC-176). */
export const MAX_LIMIT = 200;
export const MAX_CURSOR_LENGTH = 512;
/** An opaque paging cursor: base64url of the sort key. Clients only send back what they were given (M1-29). */
export const cursorString = () =>
  z.string().regex(new RegExp(`^[A-Za-z0-9_-]{1,${String(MAX_CURSOR_LENGTH)}}$`), 'Not a page cursor');
/** A list's sort, as DataTable (RAD-54) reports it. The repo maps `column` through a fixed object, so the client's
 * text never reaches SQL. */
export const sortInput = <const C extends readonly [string, ...string[]]>(columns: C) =>
  z.strictObject({ column: z.enum(columns), desc: z.boolean() });
const listBase = { after: cursorString().optional(), limit: z.number().int().min(1).max(MAX_LIMIT) };
/** A list's input: the previous page's `next` comes back as `after`; without sortable columns any `sort` is refused. */
export const listInput = <F extends z.ZodType, S extends z.ZodType = z.ZodNever>(filter: F, sort?: S) =>
  z.object({ filter, sort: (sort ?? z.never()).optional(), ...listBase });
// Passwords (ADR-001 §7a, M1-14): the schemas set only the cap; the rest is the handler's new-password check.
/** A new password's minimum, in code points of its NFC form (passwordLength). */
export const PASSWORD_MIN_LENGTH = 15;
/** Every password field's cap, sign-in included, so a password that could be set can always be typed at sign-in. */
export const PASSWORD_MAX_LENGTH = 1024;
/** Code points of its NFC form, which is also what gets hashed. */
export const passwordLength = (password: string): number => [...password.normalize('NFC')].length;
export const newPasswordFields = z.registry<{ check: 'new_password' }>();
/** A password a person is setting: invite accept, reset and change. Only those three routes may use it (M1-19). */
export const newPassword = () => z.string().max(PASSWORD_MAX_LENGTH).register(newPasswordFields, { check: 'new_password' });
export const reasonFields = z.registry<{ keep: 'change_reason' }>();
/** Why a change that removes access or power was made; each audit row carries its id, never its text (RAD-36). */
export const reason = () => z.string().trim().min(1, 'Say why, in your own words').max(500)
  .register(reasonFields, { keep: 'change_reason' });
/** A password typed to prove who you are: sign-in, and the current password on a change. No rule but the cap. */
export const passwordString = () => z.string().min(1).max(PASSWORD_MAX_LENGTH);
/** A search box's text, sent as `filter.search` (RAD-52's useApiSearch). The server splits it into words. */
export const searchText = () => z.string().max(100, 'Search for at most 100 characters');
/** A date filter, `filter.from` to `filter.to`, both included and either one optional (M1-29). */
export const dateRange = () => z.object({ from: dateString().optional(), to: dateString().optional() })
  .refine((r) => r.from === undefined || r.to === undefined || r.from <= r.to,
    { error: 'The start date is after the end date', path: ['to'] });
/** The document lists' search box and date range (RAD-208), spread into a list's filter: `search` finds a number or a
 * party's name, `dates` the business date. */
export const listFilter = { search: searchText().optional(), dates: dateRange().optional() };
/** Where a posted invoice's or bill's payments leave it; `reversed` is settled by credit or debit notes, with no money. */
export const paymentStatus = () => z.enum(['not_paid', 'partially_paid', 'paid', 'reversed']);
export type PaymentStatus = z.output<ReturnType<typeof paymentStatus>>;
/** Who did something (lib-platform's principalsOf): a person's name, or null. A display name isn't pii(). */
export const principalOut = z.object({ kind: z.enum(['user', 'system', 'link']), id: z.string(), displayName: z.string().nullable() });
/** A route's input as its service gets it, and its answer as the service gives it. */
export type In<C extends { input: z.ZodType }> = z.output<C['input']>;
export type Out<C extends { output: z.ZodType }> = z.input<C['output']>;
/** A list's output: `{ items, next }`, `next` null on the last page. There is no total count (RC-176). */
export const listOf = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), next: z.string().nullable() });

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
/** A permission key, "module:action". M1-17 lists them and says which roles hold them. */
export type PermissionKey = `${string}:${string}`;
type ReadTx = { readOnly: true; isolation: 'read committed' | 'repeatable read'; statementTimeoutMs?: number };
/** The usual read and write transactions; a contract or job names its own only to change one. */
export const READ_TX = Object.freeze({ readOnly: true, isolation: 'read committed' } as const);
export const WRITE_TX = Object.freeze({ readOnly: false, isolation: 'read committed' } as const);
type WriteTx = { readOnly: false; isolation: 'read committed'; statementTimeoutMs?: number };
/** Who may call it (ADR-001 §6a). A public route names its rate-limit class (M1-21). */
type Access =
  | { auth: 'session'; perm: PermissionKey }
  | { auth: 'public'; rateLimit: string; perm: PermissionKey | null }
  | { auth: 'webhook'; perm: null }
  /** A public link's route (ADR-001 §6a, RAD-41): one `action` on the link's record; a POST with its `token`. */
  | { auth: 'link'; action: string; rateLimit: string; perm: null };

/** `'exempt'` only on a route whose answer sets or clears the session cookie (ADR-001 §7a). */
export type Idempotency = 'exempt' | undefined;

export type ContractSpec<M extends Method, I extends z.ZodType, O extends z.ZodType, E extends string,
  X extends Idempotency = undefined> = Access & RouteSpec<M, I, O, E, X>;
type RouteSpec<M extends Method, I extends z.ZodType, O extends z.ZodType, E extends string, X extends Idempotency> = {
  method: M;
  /** Lower-case segments and `:name` parameters, each a key of the input: "/sales/invoices/:id". */
  path: string;
  /** A GET can't write (ADR-002 §4), so a cross-site GET can't either. */
  tx: M extends 'GET' ? ReadTx : ReadTx | WriteTx;
  input: I;
  output: O;
  /** The business-rule codes this route may answer with (422), beyond the platform's. */
  errors?: readonly E[];
  /** A database refusal a person can cause, `<SQLSTATE>:<constraint>`, mapped to one of `errors` (ADR-005 §9). */
  dbErrors?: Readonly<Record<string, { readonly code: E; readonly message: string }>>;
  /** No Idempotency-Key, since a stored answer can't set a cookie; lib-platform's fixed list only (ADR-001 §7a). */
  idempotency?: X;
  /** An answer holding a secret: claimed, never stored, so a repeat gets `answer_not_kept` (RAD-32); fixed list only. */
  storesAnswer?: false;
  /** A printout (RAD-120): a GET answered with a PDF's bytes (`pdfBytes()`), logged as a look at `table`'s `id`. */
  print?: { table: string };
};
export type Contract<M extends Method = Method, I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType,
  E extends string = string, X extends Idempotency = Idempotency> =
  Readonly<ContractSpec<M, I, O, E, X> & { errors: readonly E[]; params: readonly string[];
    dbErrors: Readonly<Record<string, { readonly code: E; readonly message: string }>> }>;

const PATH = /^(\/([a-z0-9]+(-[a-z0-9]+)*|:[a-z][A-Za-z0-9]*))+$/;
const LINK_ACTION = /^(platform|hr|gst|ops|accounts|crm|stock|payroll|purchasing|sales|service)\.[a-z][a-z0-9_]*$/;
const CODE = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
// A SQLSTATE (five digits or capitals) and a constraint name, which stays under 63 bytes (ADR-005 §1).
const DB_ERROR = /^[0-9A-Z]{5}:[a-z][a-z0-9_]{0,62}$/;

// shortcut: input and output JSON Schemas must match, which refuses .transform(), pipes, .default(), z.date() and
// z.bigint(); z.coerce and .trim() pass, so review still watches for them. additionalProperties is output-only in zod.
const json = (s: unknown) => JSON.stringify(s, (k, v: unknown) => (k === 'additionalProperties' ? undefined : v));
function wireExact(name: string, schema: z.ZodType): void {
  let input: string, output: string;
  try {
    input = json(z.toJSONSchema(schema, { io: 'input' }));
    output = json(z.toJSONSchema(schema, { io: 'output' }));
  } catch (e) {
    throw new TypeError(`${name} isn't plain JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (input !== output) throw new TypeError(`${name} changes the value it reads (a transform, pipe or default)`);
}

/** A printout's answer (RAD-120): the PDF's bytes, and the other records (its party) it shows, each logged as a look. */
export const pdfBytes = () => z.object({ pdf: z.custom<Uint8Array>((v) => v instanceof Uint8Array, 'A PDF'),
  looks: z.array(z.object({ table: z.string(), id: z.string() })) });

/** Declares a route. Throws at load time on a contract that breaks a wire or transaction rule. */
export function defineContract<const M extends Method, I extends z.ZodType, O extends z.ZodType,
  const E extends string = never, const X extends Idempotency = undefined>(spec: ContractSpec<M, I, O, E, X>):
  Contract<M, I, O, E, X> {
  const at = `${spec.method} ${spec.path}`;
  if (!PATH.test(spec.path)) throw new TypeError(`${at}: the path must be lower-case segments and :params`);
  const params = spec.path.split('/').filter((s) => s.startsWith(':')).map((s) => s.slice(1));
  const keys = spec.input instanceof z.ZodObject ? Object.keys(spec.input.shape) : [];
  for (const p of params) if (!keys.includes(p)) throw new TypeError(`${at}: :${p} isn't a field of the input`);
  // A link's token travels in a POST body, never a path or a query (ADR-001 §7a), and the handler reads it there.
  if (spec.auth === 'link') {
    if (spec.method !== 'POST') throw new TypeError(`${at}: a link route is a POST, so its token travels in the body`);
    if (!keys.includes('token') || params.includes('token')) throw new TypeError(`${at}: a link route's input has a token, in the body`);
    if (!LINK_ACTION.test(spec.action)) throw new TypeError(`${at}: a link route's action is <module>.<what>`);
    // Its one record is the link's (ctx.principal.recordId), never one the holder names: no id in its input.
    const ids = keys.filter((k) => k === 'id' || /Id$|_id$/.test(k));
    if (ids.length > 0) throw new TypeError(`${at}: a link route's record is the link's, so its input has no ${ids.join(', ')}`);
  }
  if (spec.method === 'GET' && !spec.tx.readOnly) throw new TypeError(`${at}: a GET must be read-only`);
  if (!spec.tx.readOnly && spec.tx.isolation !== 'read committed') throw new TypeError(`${at}: a write is read committed`);
  if (spec.tx.readOnly && (spec.idempotency !== undefined || spec.storesAnswer !== undefined)) {
    throw new TypeError(`${at}: only a write declares idempotency or storesAnswer`);
  }
  if (spec.idempotency !== undefined && spec.storesAnswer !== undefined) {
    throw new TypeError(`${at}: an exempt route stores no answer, so it doesn't declare storesAnswer`);
  }
  const ms = spec.tx.statementTimeoutMs;
  // 0 would switch the timeout off (RC-080); the configured maximum is checked by the handler (M1-08).
  if (ms !== undefined && !(Number.isInteger(ms) && ms > 0)) throw new TypeError(`${at}: statementTimeoutMs must be a positive integer`);
  const errors = spec.errors ?? [];
  for (const c of errors) {
    if (!CODE.test(c) || Object.hasOwn(PLATFORM_ERRORS, c)) throw new TypeError(`${at}: "${c}" can't be a contract's error code`);
  }
  if (new Set(errors).size !== errors.length) throw new TypeError(`${at}: an error code is listed twice`);
  const dbErrors = spec.dbErrors ?? {};
  for (const [key, { code, message }] of Object.entries(dbErrors)) {
    if (!DB_ERROR.test(key)) throw new TypeError(`${at}: "${key}" isn't <SQLSTATE>:<constraint>`);
    if (!errors.includes(code)) throw new TypeError(`${at}: ${key} maps to ${code}, which its errors don't list`);
    if (message.trim() === '') throw new TypeError(`${at}: ${key} needs the message a person sees`);
  }
  if (spec.print !== undefined && (spec.method !== 'GET' || !keys.includes('id'))) {
    throw new TypeError(`${at}: a printout is a GET of one record, by its id`);
  }
  wireExact(`${at} input`, spec.input);
  // A printout's answer is bytes, not JSON, so only its input is checked as wire.
  if (spec.print === undefined) wireExact(`${at} output`, spec.output);
  return Object.freeze({ ...spec, errors, params, dbErrors: Object.freeze({ ...dbErrors }) });
}

/** A signed-in route needing `perm`: tx is READ_TX for a GET and WRITE_TX otherwise, unless `spec` names its own. */
export const sessionContract = <const M extends Method, I extends z.ZodType, O extends z.ZodType,
  const E extends string = never, const X extends Idempotency = undefined>(method: M, path: string, perm: PermissionKey,
  spec: Omit<RouteSpec<M, I, O, E, X>, 'method' | 'path' | 'tx'> & Partial<Pick<RouteSpec<M, I, O, E, X>, 'tx'>>):
  Contract<M, I, O, E, X> => defineContract<M, I, O, E, X>({
  method, path, auth: 'session', perm, tx: (method === 'GET' ? READ_TX : WRITE_TX) as RouteSpec<M, I, O, E, X>['tx'], ...spec,
});

type Sent = { method: Method; path: string; body: string | undefined };

/** Path parameters in the path; the rest as JSON, in `?input=` for GET and DELETE, else the body. */
export function requestFor(c: Contract, input: unknown): Sent {
  const rest: Record<string, unknown> = input !== null && typeof input === 'object' ? { ...input } : {};
  let path = c.path;
  for (const p of c.params) {
    const v = rest[p];
    if (typeof v !== 'string' || v === '') throw new TypeError(`${c.method} ${c.path}: :${p} needs a value`);
    path = path.replace(`:${p}`, encodeURIComponent(v));
    delete rest[p];
  }
  const payload = c.params.length > 0 || input === undefined ? rest : input;
  const json = JSON.stringify(payload);
  if (c.method === 'GET' || c.method === 'DELETE') {
    return { method: c.method, path: json === '{}' ? path : `${path}?input=${encodeURIComponent(json)}`, body: undefined };
  }
  return { method: c.method, path, body: json };
}

export type InputResult<T> = { ok: true; value: T } | { ok: false; error: Omit<ErrorEnvelope<'invalid_input'>, 'requestId'> };

const invalid = (issues: Issue[]): InputResult<never> =>
  ({ ok: false, error: { code: 'invalid_input', message: 'Some of what was sent needs correcting', issues } });

export function checkInput<I extends z.ZodType>(c: { readonly input: I }, raw: unknown): InputResult<z.output<I>> {
  const r = z.safeParse(c.input, raw);
  if (r.success) return { ok: true, value: r.data };
  return invalid(r.error.issues.map((i) => ({
    path: i.path.map((k) => (typeof k === 'number' ? k : String(k))), code: i.code, message: i.message,
  })));
}

/** The handler's side of requestFor: the path parameters, `?input=` or the body, read back and checked. */
export function readInput<I extends z.ZodType>(c: Pick<Contract, 'method' | 'params'> & { readonly input: I }, sent: {
  params: Readonly<Record<string, string>>; query?: string | undefined; body?: unknown }): InputResult<z.output<I>> {
  const inUrl = c.method === 'GET' || c.method === 'DELETE';
  // A write's input is its body only, so it never lands in an access log or a browser's history.
  if (!inUrl && sent.query !== undefined) {
    return invalid([{ path: [], code: 'input_in_url', message: `A ${c.method} sends its input in the body, not the URL` }]);
  }
  let raw: unknown = inUrl ? undefined : sent.body;
  if (sent.query !== undefined) {
    try {
      raw = JSON.parse(sent.query);
    } catch {
      return invalid([{ path: [], code: 'invalid_json', message: 'The request is not valid JSON' }]);
    }
  }
  if (c.params.length > 0) {
    const base = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    raw = { ...base, ...Object.fromEntries(c.params.map((p) => [p, sent.params[p]])) };
  }
  return checkInput(c, raw ?? {});
}

type FilterOf<I> = I extends z.ZodObject<{ filter: z.ZodObject<infer F> }> ? F : never;
/**
 * A list's GET read as a POST (RAD-236, ADR-001 §7a): the same permission, input, output, errors and read-only transaction,
 * so no idempotency key, no change audit, same paging, masking and rate limit, but the input travels in the body and never
 * lands in an access log. `extra` is the filter fields that only the POST takes (a phone, an email, a free search): the
 * GET's filter is strict, so a GET sent with them is refused. Name its path `<resource>/find`.
 */
export function readByPost<const E extends string, I extends z.ZodObject<{ filter: z.ZodObject }>, O extends z.ZodType,
  X extends z.ZodRawShape>(get: Contract<'GET', I, O, E, undefined>, path: string, extra: X):
  Contract<'POST', z.ZodObject<Omit<I['shape'], 'filter'> & { filter: z.ZodObject<FilterOf<I> & X> }>, O, E, undefined> {
  if (get.auth !== 'session') throw new TypeError(`${get.path}: only a signed-in list is read by POST`);
  const { filter, ...rest } = get.input.shape;
  return defineContract({ auth: 'session', perm: get.perm, method: 'POST', path, tx: READ_TX, errors: get.errors,
    input: z.object({ ...rest, filter: filter.extend(extra) }), output: get.output }) as never; // typed by the return type above
}

/** A section heading (up to 100 characters) or a note (up to 500) after item line `afterLine` (0: before the first) on a
 * quote, order, invoice, purchase order or bill (RAD-228, RAD-239). It carries no amount; the services refuse an `afterLine`
 * past the last line and a longer section (lib-platform's checkedTexts). Counted in characters, as the database's CHECK counts
 * them, and without what PostgreSQL can't store (a NUL, half a surrogate pair). */
export const textIn = z.object({ afterLine: z.number().int().min(0).max(200), kind: z.enum(['section', 'note']),
  text: z.string().trim().min(1).refine((s) => [...s].length <= 500, 'At most 500 characters').refine((s) => !s.includes('\0') && s.isWellFormed(), 'Not text') });
