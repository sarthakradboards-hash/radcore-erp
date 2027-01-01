// ADR-002 "The config is tested": on sample files, which local rules are on at error, with their full selector and
// pattern sets, and the exact zone of each rule. The expected options are literals in tools/eslint-options.json, not
// read back from the config, so dropping a selector, widening a zone or a later block overriding a rule fails here.
import { readFileSync } from 'node:fs';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import drizzleConfig from '../drizzle.config.ts';
import { L1_EXTRA_NAMES, L1_SQL_ZONE, L8_LIFTED, REQUEST_CONTEXT_HELPER, ZONES } from '../eslint.config.mjs';

const VIEW = 'packages/db/views/!(index|*.test|*.d).ts';
const PINNED = JSON.parse(readFileSync('tools/eslint-options.json', 'utf8')) as
  Record<string, { allowNames?: string[]; imports?: { message: string }[] }>;

// The two hand-kept lists of table files can't drift (the architect on RAD-92): drizzle-kit reads every file lint lets
// declare a table, so none is left out of a migration.
it('has drizzle.config read every file that may declare a table', () => {
  expect(drizzleConfig.schema).toEqual(expect.arrayContaining(ZONES['radcore/tables-in-schema'] ?? ['none']));
});

it('each zone is exactly the ADR-002 table', () => {
  expect(ZONES).toEqual({
    'radcore/no-query-strings': [VIEW, 'packages/db/src/request-context.ts', 'packages/db/src/log-writers.ts', 'packages/db/src/locks.ts'],
    'radcore/no-raw-execution': ['packages/db/src/request-context.ts', 'packages/db/src/log-writers.ts', 'packages/db/src/locks.ts',
      'packages/db/src/migrate.ts'],
    'radcore/no-driver': ['packages/lib-platform/src/db/client.ts', 'packages/db/src/migrate.ts'],
    'radcore/tables-in-schema': ['packages/db/src/*/tables.ts', 'packages/db/src/platform/tables-sign-in.ts', 'packages/db/src/platform/tables-messages.ts', 'packages/db/src/ops/tables-tasks.ts', 'packages/db/src/ops/tables-assets.ts',
      'packages/db/src/sales/tables-credit.ts', 'packages/db/src/sales/tables-prices.ts', 'packages/db/src/sales/tables-bookings.ts',
      'packages/db/src/sales/tables-quick-bills.ts', 'packages/db/src/sales/tables-couriers.ts', 'packages/db/src/sales/tables-agents.ts', 'packages/db/src/sales/tables-commissions.ts', 'packages/db/src/sales/tables-amendments.ts', 'packages/db/src/sales/tables-channel.ts', 'packages/db/src/stock/tables-channel.ts', 'packages/db/src/stock/tables-moves.ts', 'packages/db/src/stock/tables-job-work.ts',
      'packages/db/src/purchasing/tables-orders.ts', 'packages/db/src/purchasing/tables-receipts.ts', 'packages/db/src/purchasing/tables-bills.ts', 'packages/db/src/purchasing/tables-returns.ts', 'packages/db/src/purchasing/tables-imports.ts', 'packages/db/src/purchasing/tables-credits.ts', 'packages/db/src/accounts/tables-close.ts', 'packages/db/src/accounts/tables-expenses.ts', 'packages/db/src/accounts/tables-tds.ts', 'packages/db/src/accounts/tables-transfers.ts', 'packages/db/src/accounts/tables-bank.ts', 'packages/db/src/accounts/tables-filings.ts', 'packages/db/src/accounts/tables-opening.ts', 'packages/db/src/accounts/tables-reconciliation.ts', 'packages/db/src/service/tables-setup.ts', 'packages/db/src/service/tables-catalog.ts', 'packages/db/src/service/tables-staff.ts', 'packages/db/src/service/tables-work.ts', 'packages/db/src/service/tables-estimates.ts', 'packages/db/src/service/tables-jobs.ts', 'packages/db/src/service/tables-claims.ts', 'packages/db/src/service/tables-riders.ts', 'packages/db/src/hr/tables-hiring.ts', 'packages/db/src/hr/tables-attendance.ts', 'packages/db/src/hr/tables-leave.ts', 'packages/db/src/payroll/tables-pay.ts', 'packages/db/src/payroll/tables-runs.ts', 'packages/db/src/payroll/tables-statutory.ts',
      'packages/db/src/columns.ts'],
    'radcore/views-in-views': [VIEW],
    'radcore/outbound-only': ['packages/lib-platform/src/http/outbound.ts'],
  });
  expect(L1_SQL_ZONE).toEqual([VIEW, 'packages/db/src/*/tables.ts', 'packages/db/src/platform/tables-sign-in.ts', 'packages/db/src/platform/tables-messages.ts', 'packages/db/src/ops/tables-tasks.ts', 'packages/db/src/ops/tables-assets.ts',
    'packages/db/src/sales/tables-credit.ts', 'packages/db/src/sales/tables-prices.ts', 'packages/db/src/sales/tables-bookings.ts',
    'packages/db/src/sales/tables-quick-bills.ts', 'packages/db/src/sales/tables-couriers.ts', 'packages/db/src/sales/tables-agents.ts', 'packages/db/src/sales/tables-commissions.ts', 'packages/db/src/sales/tables-amendments.ts', 'packages/db/src/sales/tables-channel.ts', 'packages/db/src/stock/tables-channel.ts', 'packages/db/src/stock/tables-moves.ts', 'packages/db/src/stock/tables-job-work.ts',
      'packages/db/src/purchasing/tables-orders.ts', 'packages/db/src/purchasing/tables-receipts.ts', 'packages/db/src/purchasing/tables-bills.ts', 'packages/db/src/purchasing/tables-returns.ts', 'packages/db/src/purchasing/tables-imports.ts', 'packages/db/src/purchasing/tables-credits.ts', 'packages/db/src/accounts/tables-close.ts', 'packages/db/src/accounts/tables-expenses.ts', 'packages/db/src/accounts/tables-tds.ts', 'packages/db/src/accounts/tables-transfers.ts', 'packages/db/src/accounts/tables-bank.ts', 'packages/db/src/accounts/tables-filings.ts', 'packages/db/src/accounts/tables-opening.ts', 'packages/db/src/accounts/tables-reconciliation.ts', 'packages/db/src/service/tables-setup.ts', 'packages/db/src/service/tables-catalog.ts', 'packages/db/src/service/tables-staff.ts', 'packages/db/src/service/tables-work.ts', 'packages/db/src/service/tables-estimates.ts', 'packages/db/src/service/tables-jobs.ts', 'packages/db/src/service/tables-claims.ts', 'packages/db/src/service/tables-riders.ts', 'packages/db/src/hr/tables-hiring.ts', 'packages/db/src/hr/tables-attendance.ts', 'packages/db/src/hr/tables-leave.ts', 'packages/db/src/payroll/tables-pay.ts', 'packages/db/src/payroll/tables-runs.ts', 'packages/db/src/payroll/tables-statutory.ts',
      'packages/db/src/columns.ts',
      'packages/db/src/request-context.ts', 'packages/db/src/log-writers.ts', 'packages/db/src/locks.ts']);
  expect(L1_EXTRA_NAMES).toEqual({
    'packages/db/src/*/relations.ts': ['relations'],
    'packages/db/src/conditions.ts': ['notInArray'],
    'packages/db/src/module-tx.ts': ['getOperators', 'getOrderByOperators', 'is', 'getTableName'],
    'packages/db/src/migrate.ts': ['drizzle', 'migrate'],
    'packages/lib-platform/src/db/client.ts': ['drizzle'],
  });
  expect(L8_LIFTED).toEqual({ 'packages/lib-platform/src/import/isolate.ts': ['worker_threads'],
    'packages/lib-platform/src/import/pdf-thread.ts': ['worker_threads'],
    'packages/lib-platform/src/print/pool.ts': ['worker_threads'], 'packages/lib-platform/src/print/render-thread.ts': ['worker_threads'] });
  expect(REQUEST_CONTEXT_HELPER).toBe('applyRequestContext');
});

const ALLOW = PINNED['radcore/no-sql']?.allowNames ?? [];
const L1 = { base: { allowNames: ALLOW }, zone: { allowNames: [...ALLOW, 'sql'], zone: true } };
// Every sample here is TypeScript in a tsconfig, so E6's typed half is on for each (RAD-67).
const EVERYWHERE = ['radcore/no-driver', 'radcore/no-raw-html', 'radcore/e6-no-float-money', 'radcore/e6-branded-money',
  'radcore/tables-in-schema',
  'radcore/views-in-views', 'radcore/no-jsonb',
  'radcore/no-subpath-imports', 'radcore/no-declare'];
const SERVER = ['radcore/no-query-strings', 'radcore/no-raw-execution', 'radcore/outbound-only', ...EVERYWHERE];
const LIB = [...SERVER, 'radcore/e4-no-escape', 'radcore/d7-no-db-reexport'];
const TYPED_E4 = ['no-unsafe-member-access', 'no-unsafe-call', 'no-unsafe-assignment', 'no-unsafe-return', 'no-unsafe-argument']
  .map((r) => `@typescript-eslint/${r}`);
const without = (list: string[], ...drop: string[]) => list.filter((r) => !drop.includes(r));
// The import file's isolate: L8 with node:worker_threads (and only that) out of its import list.
const L8_PINNED = PINNED['radcore/outbound-only'];
const ISOLATE_L8 = { ...L8_PINNED, imports: [{ message: L8_PINNED?.imports?.[0]?.message,
  source: '^(node:)?(undici|axios|got|node-fetch|ws|http|https|http2|net|tls|dgram|child_process|module|vm|inspector|cluster)(/.*)?$' },
L8_PINNED?.imports?.[1]] };

// For each sample: the radcore rules on (beyond L1), L1's options, and whether E4's typed rules apply.
const SAMPLES: Record<string, { rules: string[]; l1: object; typed: boolean; server: boolean; options?: Record<string, object> }> = {
  'packages/db/src/sales/repo.ts': { rules: [...SERVER, 'radcore/e4-no-escape'], l1: L1.base, typed: true, server: true },
  // A module service also has E7, its record-scope backstop (RAD-85); its test file doesn't.
  'packages/lib-sales/src/services/invoices.ts': { rules: [...LIB, 'radcore/e7-scope-on-owned-reads'], l1: L1.base, typed: true, server: true },
  'apps/api/src/routes/sales.ts': { rules: [...SERVER, 'radcore/e1-route-files'], l1: L1.base, typed: false, server: true },
  'packages/db/views/index.ts': { rules: SERVER, l1: L1.base, typed: false, server: true },
  'packages/db/views/receivables-ageing.ts': {
    rules: without(SERVER, 'radcore/no-query-strings', 'radcore/views-in-views'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/request-context.ts': {
    rules: without(SERVER, 'radcore/no-query-strings', 'radcore/no-raw-execution'),
    l1: { ...L1.zone, helper: 'applyRequestContext' }, typed: false, server: true },
  // The calls to the log functions (RAD-31): `sql` in its exported functions only.
  'packages/db/src/log-writers.ts': {
    rules: without(SERVER, 'radcore/no-query-strings', 'radcore/no-raw-execution'),
    l1: { ...L1.zone, exportedFunctions: true }, typed: false, server: true },
  // A numbering series' turn and draw (RAD-115): `sql` in its exported functions only.
  'packages/db/src/locks.ts': {
    rules: without(SERVER, 'radcore/no-query-strings', 'radcore/no-raw-execution'),
    l1: { ...L1.zone, exportedFunctions: true }, typed: false, server: true },
  'packages/lib-sales/src/services/invoices.test.ts': {
    rules: LIB, l1: { ...L1.base, importExpressions: false }, typed: true, server: true },
  // Beyond ADR-002's seven: a view's test file is outside the zone, and so is a web page.
  'packages/db/views/receivables-ageing.test.ts': { rules: SERVER, l1: { ...L1.base, importExpressions: false }, typed: false, server: true },
  'packages/db/src/sales/tables.ts': { rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/platform/tables-sign-in.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/platform/tables-messages.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/sales/tables-credit.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/sales/tables-prices.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/sales/tables-bookings.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/sales/tables-agents.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/sales/tables-commissions.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/sales/tables-couriers.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/sales/tables-quick-bills.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/sales/tables-amendments.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/sales/tables-channel.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/stock/tables-channel.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/stock/tables-moves.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/purchasing/tables-orders.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/purchasing/tables-receipts.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/purchasing/tables-bills.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/purchasing/tables-returns.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/purchasing/tables-imports.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/purchasing/tables-credits.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/payroll/tables-pay.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/payroll/tables-runs.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/payroll/tables-statutory.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/hr/tables-attendance.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/hr/tables-leave.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/hr/tables-hiring.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/service/tables-claims.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/accounts/tables-close.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/accounts/tables-expenses.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/accounts/tables-tds.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/accounts/tables-transfers.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/accounts/tables-bank.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/accounts/tables-filings.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/accounts/tables-reconciliation.ts': {
    rules: without(SERVER, 'radcore/tables-in-schema'), l1: L1.zone, typed: false, server: true },
  'packages/db/src/sales/relations.ts': {
    rules: [...SERVER, 'radcore/e4-no-escape'], l1: { allowNames: [...ALLOW, 'relations'] }, typed: true, server: true },
  'apps/web/app/page.tsx': { rules: EVERYWHERE, l1: L1.base, typed: false, server: false },
  // E3's three scopes, and D7's export guard on library entries.
  'packages/lib-common/src/money.ts': { rules: [...LIB, 'radcore/e3-no-io'], l1: L1.base, typed: true, server: true },
  // A contract and its parts in src/contract/: E3, with D7's typed guard left to dependency-cruiser's D5 (RAD-89).
  'packages/lib-sales/src/contract.ts': { rules: [...LIB, 'radcore/e3-no-io'], l1: L1.base, typed: true, server: true },
  'packages/lib-platform/src/contract/sign-in.ts': { rules: [...LIB, 'radcore/e3-no-io'], l1: L1.base, typed: true, server: true },
  // lib-common's entry: no D7 guard (it may import nothing, MAY_IMPORT []).
  'packages/lib-common/src/index.ts': { rules: [...LIB, 'radcore/e3-no-io'], l1: L1.base, typed: true, server: true },
  'packages/lib-sales/src/rules/tax.ts': { rules: [...LIB, 'radcore/e3-no-io'], l1: L1.base, typed: true, server: true },
  'packages/lib-sales/src/index.ts': { rules: [...LIB, 'radcore/d7-no-table-exports'], l1: L1.base, typed: true, server: true },
  'packages/lib-platform/src/import/isolate.ts': {
    rules: LIB, l1: L1.base, typed: true, server: true, options: { 'radcore/outbound-only': ISOLATE_L8 } },
  'packages/lib-platform/src/import/read.ts': { rules: LIB, l1: L1.base, typed: true, server: true },
};

describe.each(Object.entries(SAMPLES))('%s', (file, want) => {
  it('has exactly the expected local rules, at error, with their full options', async () => {
    const { rules } = await new ESLint().calculateConfigForFile(file);
    const local = Object.fromEntries(Object.entries(rules).filter(([id]) => id.startsWith('radcore/')));
    const expected = Object.fromEntries([
      ['radcore/no-sql', [2, want.l1]],
      ...want.rules.map((id) => [id, [2, want.options?.[id] ?? PINNED[id]]]),
    ]);
    expect(local).toEqual(expected);
  });

  it("has E2, E5, L5, L8's eval bans and (where they apply) E4's typed rules at error", async () => {
    const { rules } = await new ESLint().calculateConfigForFile(file);
    expect(rules['max-lines']).toEqual([2, { max: 400, skipBlankLines: false, skipComments: false }]);
    expect(rules['@typescript-eslint/ban-ts-comment'])
      .toEqual([2, { 'ts-ignore': true, 'ts-expect-error': true, 'ts-nocheck': true, 'ts-check': true }]);
    for (const id of TYPED_E4) expect(rules[id]?.[0] ?? 0, id).toBe(want.typed ? 2 : 0);
    for (const id of ['no-eval', 'no-new-func', 'no-implied-eval', 'drizzle/enforce-update-with-where',
      'drizzle/enforce-delete-with-where']) expect(rules[id]?.[0] ?? 0, id).toBe(want.server ? 2 : 0);
  });
});

// A sample path that isn't on disk is in no tsconfig, so these lint without type information; E6's typed half has its
// own fixtures in tools/boundary-fixtures (RAD-67).
const UNTYPED = new ESLint({ overrideConfig: { languageOptions: { parserOptions: { projectService: false } },
  rules: { 'radcore/e6-branded-money': 'off' } } });

// RC-146 (M1-46): a web link that opens a new tab must carry rel="noopener noreferrer".
it('refuses target="_blank" without rel="noopener noreferrer" in the web app', async () => {
  const lint = async (code: string) => (await UNTYPED.lintText(code, { filePath: 'apps/web/app/x.tsx' }))[0]
    ?.messages.map((m) => m.ruleId);
  expect(await lint('export const A = (u: string) => <a href={u} target="_blank">x</a>;\n'))
    .toEqual(['react/jsx-no-target-blank']);
  expect(await lint('export const A = (u: string) => <a href={u} target="_blank" rel="noopener noreferrer">x</a>;\n'))
    .toEqual([]);
}, 60_000);
