// The people the journeys sign in as (RAD-58). They are written straight into the e2e database as its superuser,
// because inviting them through the app would need the mail outbox; their password is new each run. Signing in is
// never faked: it goes through the api, with the authenticator (D-19) enrolled and answered like a phone would.
// - global-setup.ts seeds one person per built-in role and saves each one's signed-in browser state (`stateFor`).
// - A journey that changes someone (enrols them, locks them out, revokes their role) seeds its own with `seedPerson`,
//   so engines, retries and reruns never share one.
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { request, test, type APIRequestContext, type APIResponse, type BrowserContext, type Page } from '@playwright/test';
import { Secret, TOTP, URI } from 'otpauth';
import pg from 'pg';
import { gstinCheckChar } from '../packages/lib-common/src/identity.ts';
import { createPasswords } from '../packages/lib-platform/src/auth/passwords.ts';

/** The e2e database as its superuser: only the seeding here uses it, never the app. */
const SEED_DATABASE_URL = process.env['E2E_SEED_DATABASE_URL'] ?? 'postgres://radcore@127.0.0.1:5432/radcore_e2e';
/** Per run, git-ignored: the password, each person's authenticator secret and signed-in state. */
const AUTH_DIR = fileURLToPath(new URL('./.auth/', import.meta.url));
const file = (name: string) => `${AUTH_DIR}${name}`;

export type Person = { id: string; email: string; name: string; role: string };

/** The password every seeded person has this run (global-setup.ts writes it). */
export const password = (): string => readFileSync(file('password.txt'), 'utf8').trim();
export function newPassword(): void {
  mkdirSync(AUTH_DIR, { recursive: true });
  writeFileSync(file('password.txt'), randomBytes(18).toString('base64url'));
}

let passwords: ReturnType<typeof createPasswords> | undefined;

export async function withDb<T>(work: (db: pg.Client) => Promise<T>): Promise<T> {
  const db = new pg.Client({ connectionString: SEED_DATABASE_URL });
  await db.connect();
  try {
    await db.query('begin');
    // Every write to an audited table names who made it (the audit trigger refuses one that doesn't).
    await db.query("select set_config('app.principal', 'system:e2e-seed', true)");
    const result = await work(db);
    await db.query('commit');
    return result;
  } catch (err) {
    await db.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    await db.end();
  }
}

/** A file already checked and ready, of `kind`, for a journey that saves a record naming files without uploading any. */
export const seedReadyFile = (kind: string): Promise<string> => withDb(async (db) => (await db.query<{ id: string }>(
  `insert into radcore.files (kind, store_key, filename, content_type, size, status) values ($1, $2, 'f.png', 'image/png', 2048, 'ready') returning id`,
  [kind, `${kind}/${randomUUID()}`])).rows[0]?.id ?? '');

/** Every built-in role, as the database has them. */
export const builtInRoles = (): Promise<{ key: string; name: string }[]> => withDb(async (db) =>
  (await db.query<{ key: string; name: string }>(
    'select key, name from radcore.roles where key in (select role from radcore.role_templates) order by key')).rows);

/**
 * The company profile every journey runs against (RAD-88): a name, a GSTIN (so the state, 27, Maharashtra) and an
 * address, set afresh each run. Without one, sending a quote or confirming an order refuses `company_profile_incomplete`
 * and nothing is invoiced (RAD-112, RC-112). A journey that needs the profile unset clears it itself.
 */
export async function seedCompany(): Promise<void> {
  const first14 = '27AAACE1234F1Z'; // state 27, a company PAN, entity 1, then Z; the check character follows
  await withDb((db) => db.query(
    `insert into radcore.company (id, legal_name, gstin, address_line1, city, pincode)
     values (1, 'E2E Radboards Pvt Ltd', $1, '12 Test Road', 'Pune', '411001')
     on conflict (id) do update set legal_name = excluded.legal_name, gstin = excluded.gstin,
       address_line1 = excluded.address_line1, city = excluded.city, pincode = excluded.pincode`,
    [first14 + gstinCheckChar(first14)]));
}

/** The role the books check signs in as (RAD-95): `journal:read` only, so no authenticator and no other power. */
export const BOOKS_ROLE = 'books_check'; // a role key is letters and _ only (ck_roles_key)

/**
 * Seeds the books check's own role and person (RAD-95), as the superuser like the rest. Not a built-in role (no
 * template), so global setup's loop leaves it alone; its grants are set afresh each run, so a rerun starts clean.
 */
export async function seedBooksChecker(): Promise<Person> {
  await withDb(async (db) => {
    await db.query(`insert into radcore.roles (key, name, description) values ($1, 'E2E books check', $2)
      on conflict (key) do update set name = excluded.name, description = excluded.description`,
      [BOOKS_ROLE, 'Reads the books after each e2e test (RAD-95). Journal read only.']);
    await db.query('delete from radcore.role_grants where role = $1', [BOOKS_ROLE]);
    await db.query(`insert into radcore.role_grants (role, permission, scope) values ($1, 'journal:read', 'all')`, [BOOKS_ROLE]);
  });
  return seedPerson(BOOKS_ROLE, { email: roleEmail(BOOKS_ROLE), name: 'E2E books check' });
}

/**
 * Seeds a role that is no built-in one (no template, so global setup leaves it alone) with exactly `grants`, each at
 * scope 'all', set afresh each run. For a journey that needs a person the built-in roles don't give: one with a key
 * but without another (say audit:read without cost:read, RAD-57). `session:read` is every role's, and the shell needs it.
 */
export async function seedRole(key: string, name: string, grants: readonly string[]): Promise<void> {
  await withDb(async (db) => {
    await db.query(`insert into radcore.roles (key, name, description) values ($1, $2, 'Seeded by an e2e journey')
      on conflict (key) do update set name = excluded.name`, [key, name]);
    await db.query('delete from radcore.role_grants where role = $1', [key]);
    for (const permission of grants) {
      await db.query(`insert into radcore.role_grants (role, permission, scope) values ($1, $2, 'all')`, [key, permission]);
    }
  });
}

/** One key of a seeded role at the person's own record scope instead of all (RAD-211: a seller who sees only their own invoices). */
export const seedOwnScope = (role: string, permission: string): Promise<void> => withDb(async (db) => {
  await db.query("update radcore.role_grants set scope = 'own' where role = $1 and permission = $2", [role, permission]);
});

/**
 * An active person with `role` and this run's password, and no authenticator yet. An existing address is reset to
 * that state, so a rerun starts clean. Without `email`, a new address unique to this call.
 */
export async function seedPerson(role: string, { email, name }: { email?: string; name?: string } = {}): Promise<Person> {
  const address = email ?? `${role}-${randomUUID().slice(0, 8)}@e2e.test`;
  const display = name ?? `E2E ${role} ${address.split('@')[0]}`;
  passwords ??= createPasswords();
  const hash = await (await passwords).hash(password());
  return withDb(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `insert into radcore.users (email, display_name, password_hash, password_set_at, status, role)
       values ($1, $2, $3, now(), 'active', $4)
       on conflict (email_key) do update set display_name = excluded.display_name, password_hash = excluded.password_hash,
         password_set_at = now(), status = 'active', role = excluded.role
       returning id`, [address, display, hash, role]);
    const id = rows[0]!.id;
    await db.query('delete from radcore.recovery_codes where user_id = $1', [id]);
    await db.query('delete from radcore.second_factors where user_id = $1', [id]);
    await db.query('update radcore.sessions set ended_at = now(), ended_reason = $2 where user_id = $1 and ended_at is null', [id, 'sign_out']);
    rmIfExists(secretFile(address));
    return { id, email: address, name: display, role };
  });
}

const secretFile = (email: string) => file(`totp-${email}.txt`);
function rmIfExists(path: string) {
  if (existsSync(path)) writeFileSync(path, '');
}

/** Keeps a person's authenticator secret, as their phone would. */
export const rememberSecret = (email: string, otpauthUri: string): void => {
  mkdirSync(AUTH_DIR, { recursive: true });
  writeFileSync(secretFile(email), (URI.parse(otpauthUri) as TOTP).secret.base32);
};

/**
 * The code their phone shows now. The api accepts each 30-second step once per person, so when this person's last
 * code was from this step, it waits for the next one.
 */
export async function codeFor(email: string): Promise<string> {
  const base32 = existsSync(secretFile(email)) ? readFileSync(secretFile(email), 'utf8').trim() : '';
  if (base32 === '') throw new Error(`${email} has no authenticator yet`);
  const totp = new TOTP({ secret: Secret.fromBase32(base32), algorithm: 'SHA1', digits: 6, period: 30 });
  const usedFile = file(`step-${email}.txt`);
  const step = () => Math.floor(Date.now() / 30_000);
  const used = existsSync(usedFile) ? Number(readFileSync(usedFile, 'utf8')) : -1;
  while (step() <= used) await new Promise((r) => setTimeout(r, 500));
  writeFileSync(usedFile, String(step()));
  return totp.generate();
}

/**
 * Sends again while the api answers 429 rate_limited: it counts 100 sign-in requests a minute per address
 * (ADDRESS_LIMITS), and every worker is one address. The wait is added to the test's time. An account lockout
 * (account_locked, also 429) is returned as it is.
 */
export async function waitOutRateLimit(send: () => Promise<APIResponse>): Promise<APIResponse> {
  let res = await send();
  for (let again = 0; again < 3 && res.status() === 429; again += 1) {
    const { code, retryAfterSeconds = 60 } = (await res.json()) as { code?: string; retryAfterSeconds?: number };
    if (code !== 'rate_limited') break;
    try {
      const info = test.info();
      if (info.timeout > 0) info.setTimeout(info.timeout + retryAfterSeconds * 1000);
    } catch { /* In global setup no test is running, so there is no test's time to add to. */ }
    await new Promise((r) => setTimeout(r, retryAfterSeconds * 1000));
    res = await send();
  }
  return res;
}

/**
 * Signs `email` in through the api, the way the sign-in screen does, enrolling or answering the authenticator as the
 * role requires. Returns a request context holding the session cookie (and the browser state to save from it).
 */
export async function apiSignIn(baseURL: string, email: string): Promise<APIRequestContext> {
  // Empty on purpose: inside a test a new context takes the test's signed-in state, and a sign-in that carries a session ends it.
  const api = await request.newContext({ baseURL, extraHTTPHeaders: { origin: new URL(baseURL).origin }, storageState: { cookies: [], origins: [] } });
  // The body is made on each send: a code made before a wait on the limit would be out of date after it.
  const post = async (path: string, data: () => unknown, headers: Record<string, string> = {}) => {
    const res = await waitOutRateLimit(async () => api.post(`/api${path}`, { data: await data(), headers }));
    if (!res.ok()) throw new Error(`POST ${path} for ${email}: ${res.status()} ${await res.text()}`);
    return res.json() as Promise<Record<string, unknown>>;
  };
  const first = await post('/sign-in', () => ({ email, password: password() }));
  if (first['next'] === 'enrol_second_factor') {
    const { otpauthUri } = await post('/sign-in/second-factor/enrolment', () => ({}), { 'idempotency-key': randomUUID() });
    rememberSecret(email, String(otpauthUri));
    await post('/sign-in/second-factor/enrolment/confirm', async () => ({ code: await codeFor(email) }));
  } else if (first['next'] === 'second_factor') {
    await post('/sign-in/second-factor', async () => ({ kind: 'totp', code: await codeFor(email) }));
  }
  return api;
}

type Session = Awaited<ReturnType<APIRequestContext['storageState']>>;
const sessions = new Map<string, Session>();
/**
 * Like apiSignIn, but a person signs in once per run of the process and later calls reuse that session. The api takes each
 * authenticator code once, so a second sign-in by the same person within 30 seconds waits for the next step (up to 30 s).
 * Not for a spec that signs out, changes a password or revokes sessions.
 */
export async function apiSession(baseURL: string, email: string): Promise<APIRequestContext> {
  let state = sessions.get(email);
  if (state === undefined) {
    const first = await apiSignIn(baseURL, email);
    state = await first.storageState();
    await first.dispose();
    sessions.set(email, state);
  }
  return request.newContext({ baseURL, extraHTTPHeaders: { origin: new URL(baseURL).origin }, storageState: state });
}

/** Hands the page to another person, by their session's cookies. The old page is left first: its own reads (the job alarm's,
 * every 10 seconds) would run without a session once the cookies go, and fail the test with a 401. */
export async function changePerson(page: Page, cookies: Parameters<BrowserContext['addCookies']>[0]): Promise<void> {
  await page.goto('about:blank');
  await page.context().clearCookies();
  await page.context().addCookies(cookies);
}

/** Where global-setup.ts saved the signed-in browser state of the seeded person with `role`. Each worker has an admin of
 * its own: most specs are the admin, and one shared by all workers passed the api's 600 requests a minute a person
 * (PERSON_LIMIT) and was answered 429. */
export const stateFor = (role: string, worker = process.env['TEST_PARALLEL_INDEX'] ?? '0'): string =>
  file(`state-${role}${role === 'admin' && worker !== '0' ? `-${worker}` : ''}.json`);
/** The address of the seeded person with `role`. */
export const roleEmail = (role: string): string => `${role}@e2e.test`;

/** An employee record linked to `who`'s sign-in, under `managerId` if given (a journey on attendance). */
export const seedEmployee = (who: Person, managerId: string | null = null): Promise<string> => withDb(async (db) => (await db.query<{ id: string }>(
  `insert into radcore.employees (code, name, user_id, manager_id) values ($1, $2, $3, $4) returning id`,
  [`E2E-${randomBytes(4).toString('hex').toUpperCase()}`, who.name, who.id, managerId])).rows[0]?.id ?? '');

/** An employee with no sign-in and an email address nobody with pay:read has confirmed yet (a payslip is not sent to it). */
export const seedUnconfirmedEmployee = (name: string, email: string): Promise<string> => withDb(async (db) => (await db.query<{ id: string }>(
  `insert into radcore.employees (code, name, email) values ($1, $2, $3) returning id`, [`E2E-${randomBytes(4).toString('hex').toUpperCase()}`, name, email])).rows[0]?.id ?? '');
/** What the pay job leaves for a payslip with no usable address: a row with nothing queued (the month here is made without the job). */
export const seedNoAddressRow = (payslipId: string): Promise<void> => withDb(async (db) => { await db.query(`insert into radcore.payslip_emails (payslip_id) values ($1)`, [payslipId]); });
/** HR changes an employee's email address behind the open screen. */
export const seedEmailChange = (employeeId: string, email: string): Promise<void> => withDb(async (db) => { await db.query(`update radcore.employees set email = $2 where id = $1`, [employeeId, email]); });

/** Sets an admin setting directly, as the settings screen would. */
export const seedSetting = (key: string, value: unknown): Promise<void> => withDb(async (db) => {
  await db.query(`insert into radcore.settings (key, value) values ($1, $2::json) on conflict (key) do update set value = excluded.value`, [key, JSON.stringify(value)]);
});

/** Days of Earned leave granted to an employee, as the nightly accrual would (halves of a day), for a leave journey. */
export const seedLeaveBalance = (employeeId: string, halves: number): Promise<void> => withDb(async (db) => {
  await db.query(`insert into radcore.leave_ledger (employee_id, type_id, day, halves, why, period)
    select $1, id, '2026-01-01', $2, 'accrual', $3 from radcore.leave_types where name = 'Earned'`, [employeeId, halves, `E2E-${randomBytes(4).toString('hex')}`]);
});

/** The calendar month before the server's today, as YYYY-MM: ended, and after the books lock flow-09 sets (two months back). */
export const lastMonth = (): string => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
};

/** A salary in force from April 2025 and every day of `month` marked present, so a payroll month for it pays a month's salary exactly. */
export const seedPaidEmployee = (who: Person, basic: string, month: string): Promise<string> => withDb(async (db) => {
  const id = await seedEmployee(who);
  // A state with no professional tax or LWF rows, so a month's statutory figures are PF and ESIC only whatever the month is.
  await db.query(`update radcore.employees set work_state = '07' where id = $1`, [id]);
  await db.query(`insert into radcore.salary_history (employee_id, from_date, basic, hra, other_allowances, pf_on_full_basic, status, live_from)
    values ($1, '2025-04-01', $2, '0.00', '0.00', false, 'approved', '2025-04-01')`, [id, basic]);
  await db.query(`insert into radcore.attendance_days (employee_id, day, status, source)
    select $1, d::date, 'present', 'hr' from generate_series(($2 || '-01')::date, (($2 || '-01')::date + interval '1 month - 1 day')::date, interval '1 day') d`, [id, month]);
  return id;
});

/** Confirms the PF and ESIC starting rows, as an admin does on the rates page (so a month can be approved). */
export const seedStatutoryConfirmed = (): Promise<void> => withDb(async (db) => {
  await db.query(`update radcore.pf_rates set confirmed = true`);
  await db.query(`update radcore.esic_rates set confirmed = true`);
  // Delhi has neither professional tax nor LWF here: a confirmed row of 0 says so.
  await db.query(`insert into radcore.pt_slabs (state, effective_from, gross_from, amount, confirmed) values ('07', '2000-04-01', 0, 0, true) on conflict (state, effective_from, gross_from) do update set confirmed = true`);
  await db.query(`insert into radcore.lwf_rates (state, effective_from, employee_amount, employer_amount, months, confirmed) values ('07', '2000-04-01', 0, 0, '12', true) on conflict (state, effective_from) do update set confirmed = true`);
  // Other specs' employees have no work state, and a month can't be approved while anyone in it lacks one.
  await db.query(`update radcore.employees set work_state = '07' where work_state is null`);
});

/** Opens the financial years the e2e posts in: April 2025's, today's and `month`'s (the server's dates, not the clock's). */
export const seedBooksOpen = (month: string): Promise<void> => withDb(async (db) => {
  await db.query(`insert into radcore.financial_years (start) select distinct case when extract(month from d) >= 4 then make_date(extract(year from d)::int, 4, 1)
    else make_date(extract(year from d)::int - 1, 4, 1) end from (values ('2025-04-01'::date), (current_date), (($1 || '-01')::date)) v(d) on conflict do nothing`, [month]);
});

/** Forgets a payroll month an earlier run of the same spec left (its payslips, batches and lock), so the spec can run again on one database. */
export const seedPayrollReset = (month: string): Promise<void> => withDb(async (db) => {
  // The regular month only: a leaver's final settlement of the month is another spec's (hr-exit).
  await db.query(`delete from radcore.payslip_emails where payslip_id in (select id from radcore.payslips where month_id in (select id from radcore.payroll_months where month = $1 and employee_id is null))`, [month]);
  await db.query(`delete from radcore.payslips where month_id in (select id from radcore.payroll_months where month = $1 and employee_id is null)`, [month]);
  await db.query(`delete from radcore.payroll_batches where month_id in (select id from radcore.payroll_months where month = $1 and employee_id is null)`, [month]);
  // What was paid over for the month (RAD-237) goes with its payslips, so a rerun owes what the new run holds.
  await db.query(`delete from radcore.statutory_payments where month = $1`, [month]);
  await db.query(`delete from radcore.payroll_months where month = $1 and employee_id is null`, [month]);
  await db.query(`delete from radcore.month_locks where month = $1 and not exists (select 1 from radcore.payroll_months where month = $1)`, [month]);
});

/** Takes an employee out of every payroll run, as an exit does, so a regular month prepared by another spec at the same moment never counts them. */
export const seedOffPayroll = (employeeId: string): Promise<void> => withDb(async (db) => {
  await db.query(`update radcore.employees set active = false where id = $1`, [employeeId]);
});

/** Forgets one leaver's final settlement and the month's lock if nothing else holds it, so hr-exit can run again on one database. */
export const seedFinalReset = (employeeId: string, month: string): Promise<void> => withDb(async (db) => {
  await db.query(`delete from radcore.payslips where month_id in (select id from radcore.payroll_months where employee_id = $1)`, [employeeId]);
  await db.query(`delete from radcore.payroll_months where employee_id = $1`, [employeeId]);
  await db.query(`delete from radcore.month_locks where month = $1 and not exists (select 1 from radcore.payroll_months where month = $1)`, [month]);
});

/** A paid month with one payslip per person (net pay as given, nothing else), and an approved bank account for those who have one:
 * the engine's own journeys are hr-payroll's; this is for the ones about who may see a payslip and the bank list. Returns the payslips' ids. */
export const seedPaidMonth = (month: string, people: readonly { employeeId: string; net: string; account: boolean }[]): Promise<string[]> => withDb(async (db) => {
  await db.query(`delete from radcore.payslip_emails where payslip_id in (select id from radcore.payslips where month_id in (select id from radcore.payroll_months where month = $1))`, [month]);
  await db.query(`delete from radcore.payslips where month_id in (select id from radcore.payroll_months where month = $1)`, [month]);
  await db.query(`delete from radcore.payroll_months where month = $1`, [month]);
  const m = (await db.query<{ id: string }>(`insert into radcore.payroll_months (month, status, rules, prepared_by) values ($1, 'paid', '{}'::json, 'e2e') returning id`, [month])).rows[0]!.id;
  const ids: string[] = [];
  for (const p of people) {
    ids.push((await db.query<{ id: string }>(`insert into radcore.payslips (month_id, employee_id, paid_halves, basic, hra, other_allowances, net)
      values ($1, $2, 60, $3, 0, 0, $3) returning id`, [m, p.employeeId, p.net])).rows[0]!.id);
    if (p.account) {
      await db.query(`insert into radcore.bank_accounts (employee_id, from_date, holder, account_number, ifsc, status, live_from)
        values ($1, '2000-01-01', 'E2E Holder', '123456789012', 'SBIN0001234', 'approved', '2000-01-01') on conflict do nothing`, [p.employeeId]);
    }
  }
  return ids;
});
