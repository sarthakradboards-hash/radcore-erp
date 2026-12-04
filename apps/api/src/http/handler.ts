// The one generic route handler (M1-08, ADR-001 §6): a route is only its contract and its service. Order: origin guard
// ─► rate limits ─► principal ─► input ─► Idempotency-Key ─► permission ─► new-password check ─► `before`, outside any
// transaction (ADR-001 §8, RAD-33) ─► one transaction (statement timeout, RC-080): saved-once claim (M1-09), reason
// (RAD-36), service, output check (RC-199), pii() masking (RAD-40) ─► commit ─► looks ─► cookies ─► 200. Errors map by
// code or SQLSTATE, never message text (RC-216).
import { randomUUID } from 'node:crypto';
import {
  BUSINESS_RULE_STATUS, maskedInputPath, maskOutput, newPasswordFields, PASSWORD_MIN_LENGTH, piiPlan, READ_TX as READ,
  readInput, reasonFields, sightOf, type Look, WRITE_TX as WRITE,
} from '@radcore/lib-common';
import { claimSavedOnce, cookieFor, deviceOf, isRateLimitClass, linkPrincipal, originAllowed,
  recordChangeReason, RecordedRefusal, recordLinkAccess, recordLooks, useLink, type Files, type Principal, type RequestGuards,
  type Route, type Secrets, type SessionCookie, type SignInCookie,
} from '@radcore/lib-platform';
import {
  acceptInvite, ANSWER_NOT_STORED_ROUTES, changePassword, KEY_EXEMPT_ROUTES, resetPassword, startSecondFactorEnrolment,
} from '@radcore/lib-platform/contract';
import { runInTransaction, type Alerter, type Logger } from '@radcore/lib-platform/runtime';
import express, { type CookieOptions, type Express, type NextFunction, type Request, type Response } from 'express';
import { failureOf, limited, platform, type Failure } from './failures.ts';
import { warnUndeclared, type UndeclaredMode } from './undeclared.ts';

type Database = Parameters<typeof runInTransaction>[0];

export type HandlerDeps = {
  db: Database;
  log: Logger;
  /** The session's user, or null. `route` is "METHOD /path", so GET /me can leave the idle expiry alone (RAD-34). */
  authenticate: (req: Request, route: string) => Promise<Principal | null>;
  /** PUBLIC_ORIGIN: the one origin a write may come from (ADR-001 §7a). */
  publicOrigin: string;
  /** Run before the transaction on every newPassword() field; a route with one refuses to mount without it. */
  newPasswordCheck?: ((password: string) => Promise<'too_short' | 'breached' | null>) | undefined;
  files?: Files | undefined; // ctx.files (RAD-43)
  /** For `before` steps (RAD-33); a route with one refuses to mount without it. */
  secrets?: Secrets | undefined;
  /** Per address on public and link routes, per person signed in (RAD-39). A test may leave them out. */
  guards?: RequestGuards | undefined;
  /** One alert per route and code per hour on an unexpected failure (RC-158). */
  alert?: Alerter | undefined;
  undeclared?: UndeclaredMode | undefined; // An undeclared code answers 500; `warn` also logs and warns (undeclared.ts).
};

// What the person reads under the field when the new-password check refuses (ADR-001 §7a).
const PASSWORD_REFUSALS: Readonly<Record<'too_short' | 'breached', string>> = {
  too_short: `Use at least ${PASSWORD_MIN_LENGTH} characters`,
  breached: 'This password is common or has appeared in a data breach. Choose another',
};
// Each route that sets a password must show the handler a newPassword() field to check (ADR-001 §7a).
const PASSWORD_ROUTES = new Set([acceptInvite, resetPassword, changePassword].map((c) => `${c.method} ${c.path}`));
// The one sign-in route that isn't key-exempt: it reads the pending-sign-in cookie, and stores no answer (ADR-001 §7a).
const ENROLMENT_START = `${startSecondFactorEnrolment.method} ${startSecondFactorEnrolment.path}`;
const markedKeys = (registry: { has(schema: never): boolean }) => (input: unknown): string[] =>
  Object.entries((input as { shape?: Record<string, unknown> }).shape ?? {})
    .filter(([, schema]) => registry.has(schema as never)).map(([key]) => key);
const newPasswordKeys = markedKeys(newPasswordFields);
const reasonKeys = markedKeys(reasonFields);

// The Sec-Fetch-Site values of a request that may see pii() values unmasked (ADR-005 §7c).
const DIRECT = new Set(['same-origin', 'none']);
// shortcut: a signed-out caller of a public route runs as this principal, with no permissions.
const PUBLIC: Principal = Object.freeze({ kind: 'system', name: 'public', permissions: Object.freeze([]) });
// A link route's token is looked up by this principal, in a read of its own, before the request runs as the link's holder.
const LINK_CHECK: Principal = Object.freeze({ kind: 'system', name: 'link-check', permissions: Object.freeze([]) });

/** The output broke its contract: a bug, so the transaction rolls back and the caller gets 500. */
class OutputMismatch extends Error {
  override name = 'OutputMismatch';
}

const send = (res: Response, f: Failure, requestId: string) => {
  // The body's retryAfterSeconds and Retry-After agree (RAD-61).
  if (f.retryAfterSeconds !== undefined) res.set('Retry-After', String(f.retryAfterSeconds));
  res.status(f.status).json({ code: f.code, message: f.message, issues: f.issues, requestId,
    ...(f.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: f.retryAfterSeconds }) });
};

type CookieChange = { token: string; expires: Date } | 'clear' | null;

// A UUID, as apps/web makes one per submit (ADR-001 §7a).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const onList = (list: readonly string[], route: string): boolean => list.includes(route);

export function mountRoutes(app: Express, routes: readonly Route[], deps: HandlerDeps): void {
  const router = express.Router();
  // ADR-001 §7a: httpOnly and lax; on https also __Host- and Secure (sessionCookieFor).
  const session = cookieFor(deps.publicOrigin, 'session');
  const pending = cookieFor(deps.publicOrigin, 'pending');
  const COOKIE: CookieOptions = Object.freeze({ httpOnly: true, secure: session.secure, sameSite: 'lax', path: '/' });
  router.use((_req: Request, res: Response, next: NextFunction) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  // The origin guard comes first (ADR-001 §6, M1-21): a write from anywhere but the app's own origin, or with no
  // Origin, is refused before its body is read, the key-exempt routes included (login CSRF, RC-165).
  router.use((req: Request, res: Response, next: NextFunction) => {
    if (originAllowed(req.method, req.get('origin'), deps.publicOrigin)) next();
    else send(res, platform('forbidden'), randomUUID());
  });
  router.use(express.json({ limit: '1mb' }));
  for (const { contract, service, before } of routes) {
    if (contract.auth === 'webhook') throw new TypeError(`${contract.method} ${contract.path}: a webhook takes its own lane (M1-27)`);
    const route = `${contract.method} ${contract.path}`;
    // A public or link route's class must be one the guards count, so none goes unlimited (RAD-39).
    const addressClass = contract.auth === 'public' || contract.auth === 'link' ? contract.rateLimit : null;
    if (addressClass !== null && !isRateLimitClass(addressClass)) {
      throw new TypeError(`${route}: rateLimit "${addressClass}" isn't a rate-limit class (guards.ts's ADDRESS_LIMITS)`);
    }
    if (contract.idempotency === 'exempt' && !onList(KEY_EXEMPT_ROUTES, route)) {
      throw new TypeError(`${route}: only KEY_EXEMPT_ROUTES may declare idempotency: 'exempt' (ADR-001 §7a)`);
    }
    if (contract.storesAnswer === false && !onList(ANSWER_NOT_STORED_ROUTES, route)) {
      throw new TypeError(`${route}: only ANSWER_NOT_STORED_ROUTES may declare storesAnswer: false (ADR-001 §7a)`);
    }
    const passwordKeys = newPasswordKeys(contract.input);
    const reasonKey = reasonKeys(contract.input)[0];
    // A wrapped input would hide the field and skip the check.
    if (PASSWORD_ROUTES.has(route) && passwordKeys.length === 0) {
      throw new TypeError(`${route}: sets a password, but the handler finds no newPassword() field in its input to check`);
    }
    if (passwordKeys.length > 0 && deps.newPasswordCheck === undefined) {
      throw new TypeError(`${route}: a newPassword() field needs the new-password check, and none was given`);
    }
    const secrets = deps.secrets;
    // A pii() field outside a piiRecord, or one the walk can't reach, refuses to mount (ADR-005 §7c, RAD-40).
    let plan: ReturnType<typeof piiPlan>;
    try {
      plan = piiPlan(contract.output);
    } catch (e) {
      throw new TypeError(`${route}: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (before !== undefined && secrets === undefined) throw new TypeError(`${route}: a before step needs the secrets library`);
    const handle = async (req: Request, res: Response): Promise<void> => {
      const requestId = randomUUID();
      try {
        // Per address, before the principal, the body or a transaction (ADR-001 §6, RC-088).
        if (deps.guards !== undefined && addressClass !== null && isRateLimitClass(addressClass)) {
          const wait = await deps.guards.address(addressClass, req.ip ?? '');
          if (wait > 0) return send(res, limited(wait), requestId);
        }
        // A link route runs as the link's holder alone, never as whoever's session came with it (ADR-001 §6a).
        let principal = contract.auth === 'link' ? null : await deps.authenticate(req, route);
        if (contract.auth === 'session' && principal === null) {
          // A cookie whose session has ended or expired is cleared, sign-out's included (RAD-34).
          if (session.tokenIn(req.get('cookie')) !== null) res.clearCookie(session.name, COOKIE);
          return send(res, platform('signed_out'), requestId);
        }
        // Per person, over every route (RC-194).
        if (deps.guards !== undefined && principal?.kind === 'user') {
          const wait = await deps.guards.person(principal.userId);
          if (wait > 0) return send(res, limited(wait), requestId);
        }
        const query = typeof req.query['input'] === 'string' ? req.query['input'] : undefined;
        const input = readInput(contract, { params: req.params as Record<string, string>, query, body: req.body });
        if (!input.ok) return send(res, platform('invalid_input', input.error.issues), requestId);
        // A masked value sent back would be saved over the real one (ADR-001 §7a).
        const maskedAt = contract.tx.readOnly ? null : maskedInputPath(input.value);
        if (maskedAt !== null) {
          return send(res, platform('invalid_input', [{ path: maskedAt, code: 'masked_value',
            message: 'This value is hidden from you, so it can’t be saved' }]), requestId);
        }
        // What the service gets: the input, less a link route's token, which no service, log or audit row ever sees.
        let work: unknown = input.value;
        if (contract.auth === 'link') {
          res.set('X-Robots-Tag', 'noindex');
          const { token, ...rest } = input.value as { token: string };
          // One answer by one path for every token that isn't a live link for this action, so neither the answer nor
          // its time says which links exist (the architect on RAD-41).
          const holder = await runInTransaction(deps.db, READ, LINK_CHECK, requestId,
            (ctx) => linkPrincipal(ctx, token, contract.action));
          if (holder === null) return send(res, platform('not_found'), requestId);
          principal = holder;
          work = rest;
        }
        // A key-exempt route sets or clears the session cookie, which a stored answer can't (ADR-001 §7a).
        if (!contract.tx.readOnly && contract.idempotency !== 'exempt' && !UUID.test(req.get('idempotency-key') ?? '')) {
          return send(res, platform('idempotency_key_required'), requestId);
        }
        if (contract.perm !== null && !(principal?.permissions.includes(contract.perm) ?? false)) {
          return send(res, platform(principal === null ? 'signed_out' : 'forbidden'), requestId);
        }
        // Before the transaction: the check may wait up to 3 s on Pwned Passwords, holding no connection (ADR-001 §7a).
        for (const field of passwordKeys) {
          const value = (work as Record<string, unknown>)[field];
          const refused = typeof value === 'string' ? await deps.newPasswordCheck?.(value) : null;
          if (refused !== null && refused !== undefined) {
            return send(res, { status: BUSINESS_RULE_STATUS, code: 'password_rejected', message: 'Choose a different password',
              issues: [{ path: [field], code: refused, message: PASSWORD_REFUSALS[refused] }] }, requestId);
          }
        }
        const key = req.get('idempotency-key') ?? '';
        // Only the sign-in routes see the cookies: the key-exempt ones, never stored and replayed, and the
        // second-factor enrolment start, which stores none (ADR-001 §7a).
        const exempt = contract.idempotency === 'exempt';
        const signInRoute = exempt || route === ENROLMENT_START;
        const changes: { session: CookieChange; pending: CookieChange } = { session: null, pending: null };
        let refused: RecordedRefusal | null = null;
        // Records seen unmasked (ADR-005 §7c): a write logs them with its work, a read once it commits.
        let looks: Look[] = [];
        // Only a request from this app or a typed address sees pii() unmasked: a cross-site link can't make someone
        // "look" at a record (ADR-005 §7c). The service gets the same answer (ctx.shows) to search and sort by.
        const sight = sightOf((principal ?? PUBLIC).permissions, DIRECT.has(req.get('sec-fetch-site') ?? ''));
        const shown = (answer: unknown): unknown => {
          if (plan === null) return answer;
          const m = maskOutput(plan, answer, sight);
          looks = m.looks;
          return m.value;
        };
        const cookieIn = (kind: 'session' | 'pending', tokenIn: (h: string | undefined) => string | null): SignInCookie =>
          Object.freeze({ incoming: tokenIn(req.get('cookie')),
            set: (token: string, expires: Date) => { changes[kind] = { token, expires }; },
            clear: () => { changes[kind] = 'clear'; } });
        const channel: SessionCookie = Object.freeze({ ...cookieIn('session', session.tokenIn),
          device: deviceOf(req.get('user-agent')), pending: cookieIn('pending', pending.tokenIn) });
        const cookie = signInRoute ? channel : undefined;
        // Outside any transaction (ADR-001 §8): a KMS call holds no connection. `read` is a short read-only transaction
        // of its own; the service checks nothing it read has moved.
        const meta = { before: before === undefined || secrets === undefined ? undefined : await before(work, {
          secrets, principal: principal ?? PUBLIC, cookie,
          read: (work) => runInTransaction(deps.db, READ, principal ?? PUBLIC, requestId,
            (ctx) => work(cookie === undefined ? ctx : Object.freeze({ ...ctx, cookie })), deps.files),
        }) };
        const output = await runInTransaction(deps.db, contract.tx, principal ?? PUBLIC, requestId, async (ctx) => {
          // Saved-once (M1-09): a write claims its key first and replays an earlier answer. A key-exempt route claims
          // none; a route whose answer holds a secret claims and keeps nothing.
          const once = contract.tx.readOnly || contract.idempotency === 'exempt' ? null
            : await claimSavedOnce(ctx, { route, key, input: work, storesAnswer: contract.storesAnswer !== false });
          // A replay is the first answer as it was masked, and logs nothing new (the architect on RAD-40).
          if (once?.replay === true) return once.answer;
          // Kept before the service writes, so every audit row of this change carries its id (RAD-36).
          const why = reasonKey === undefined ? undefined : (input.value as Record<string, unknown>)[reasonKey];
          if (typeof why === 'string') await recordChangeReason(ctx, why);
          // A link that changes something spends a use with the work, so both commit or neither (auditor on #134).
          if (contract.auth === 'link' && !contract.tx.readOnly) await useLink(ctx);
          let answer: unknown;
          try {
            answer = await service(Object.freeze({ ...ctx, shows: sight, ...(cookie === undefined ? {} : { cookie }) }), work, meta);
          } catch (err) {
            // A failed sign-in's record commits; the person still gets the refusal (RAD-34).
            if (!(exempt && err instanceof RecordedRefusal)) throw err;
            refused = err;
            return null;
          }
          const checked = contract.output.safeParse(answer);
          if (!checked.success) throw new OutputMismatch(`${route}: the output doesn't match its contract`);
          const answered = shown(checked.data);
          // A write's looks commit or fail with its work and its kept answer.
          if (!contract.tx.readOnly) {
            await recordLooks(ctx, looks);
            looks = [];
          }
          await once?.keep(answered);
          return answered;
        }, deps.files);
        // After the commit: a cookie for a session that rolled back would sign nobody in.
        for (const [kind, name] of [['session', session.name], ['pending', pending.name]] as const) {
          const change = changes[kind];
          if (change === 'clear') res.clearCookie(name, COOKIE);
          else if (change !== null) res.cookie(name, change.token, { ...COOKIE, expires: change.expires });
        }
        if (refused !== null) {
          warnUndeclared(deps, refused, contract.errors, `${route} (request ${requestId})`);
          return send(res, failureOf(refused, contract.errors, contract.dbErrors), requestId);
        }
        // A link's access and a read's looks are logged in their own short write after the commit, before the answer:
        // no log, no answer (ADR-005 §7c). A read-only link spends its use here, so a request that lost the race for
        // the last use gets the same not_found. A printout is a look at its one record (RAD-120).
        const printed = contract.print === undefined ? null : output as { pdf: Uint8Array; looks: readonly Look[] };
        if (contract.print !== undefined) looks.push({ table: contract.print.table, id: String((work as { id: unknown }).id) }, ...printed?.looks ?? []);
        if (principal?.kind === 'link' || looks.length > 0) {
          await runInTransaction(deps.db, WRITE, principal ?? PUBLIC, requestId, async (ctx) => {
            if (principal?.kind === 'link') {
              if (contract.tx.readOnly) await useLink(ctx);
              await recordLinkAccess(ctx);
            }
            await recordLooks(ctx, looks);
          });
        }
        if (printed === null) res.status(200).json(output);
        else res.status(200).type('application/pdf').send(Buffer.from(printed.pdf));
      } catch (err) {
        const failure = failureOf(err, contract.errors, contract.dbErrors);
        warnUndeclared(deps, err, contract.errors, `${route} (request ${requestId})`);
        // Ids only: never the input, the output or a value from the database (RAD-29).
        if (failure.status >= 500) deps.log.error(`${route} failed (request ${requestId})`, err);
        send(res, failure, requestId);
        // After the answer: keyed on the route's template, never its URL, so one failing route is one alert (RC-158).
        if (failure.status >= 500) {
          await deps.alert?.(`${route} failed with ${failure.code} (request ${requestId})`, `api ${route} ${failure.code}`);
        }
      }
    };
    router[contract.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete'](contract.path, handle);
  }
  // A body that isn't JSON, or is too large, never reaches a route.
  router.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    const type = (err as { type?: unknown }).type;
    if (type === 'entity.parse.failed' || type === 'entity.too.large') {
      send(res, platform('invalid_input', [{ path: [], code: String(type), message: 'The request body is not valid JSON, or is too large' }]), randomUUID());
      return;
    }
    next(err);
  });
  app.use(router);
}
