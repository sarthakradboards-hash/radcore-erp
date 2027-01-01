// RAD-84 (M1-19, RC-153): which libraries each route's and job's own code reaches, worked out from the code and
// compared with the hand-written ROUTE_REACH (tools/permission-manifest.ts). The api's and worker's lists are read as
// the code writes them: each route or job file holds only define* calls in its default export (E1), so the i-th call
// is the i-th route it mounts, and its service, its `before` and the define helper resolve, through TypeScript, to the
// files that declare them. A route built at start (createAuth's) or a job built there (the email jobs) resolves to
// what builds it. dependency-cruiser then follows each of those files' imports, through every file, to the libraries.
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative, resolve } from 'node:path';
import { createClientErrors, loadConfig, type JobDefinition, type Route } from '@radcore/lib-platform';
import { createAuth } from '@radcore/lib-platform/runtime';
import { testSettings } from '@radcore/test-helpers';
import { cruise } from 'dependency-cruiser';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { settingsRoutes } from '../apps/api/src/catalogue.ts';
import { createEnquiryForm } from '@radcore/lib-crm';
import { createCounterForm } from '@radcore/lib-service';
import { apiRoutes } from '../apps/api/src/routes.ts';
import { workerJobs } from '../apps/worker/src/worker-jobs.ts';
import { ROUTE_REACH } from './permission-manifest.ts';

/** The push job's dependencies, which these tests never use: they list the jobs, not run them. */
const NO_PUSH = { secrets: undefined as never, outbound: () => undefined as never, publicOrigin: 'http://127.0.0.1' };

const LISTS = { api: 'apps/api/src/routes.ts', worker: 'apps/worker/src/worker-jobs.ts' };
const ROOT = resolve('.');
const repoPath = (f: string) => relative(ROOT, f).replaceAll('\\', '/');
const compilerOptions = ts.parseJsonConfigFileContent(ts.readConfigFile('tsconfig.base.json', ts.sys.readFile).config,
  ts.sys, ROOT).options;
const program = ts.createProgram(Object.values(LISTS), compilerOptions);
const checker = program.getTypeChecker();

/** The file that declares what `n` names: through an import or re-export, and for `a.b`, b's own declaration. */
function declaringFile(n: ts.Node): string | null {
  let s = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(n) ? n.name : n);
  if (s !== undefined && s.flags & ts.SymbolFlags.Alias) s = checker.getAliasedSymbol(s);
  const d = s?.declarations?.[0];
  return d === undefined ? null : repoPath(d.getSourceFile().fileName);
}
const isParameter = (n: ts.Identifier) => checker.getSymbolAtLocation(n)?.declarations?.some(ts.isParameter) === true;
/** Every file a call's callee and its arguments from `from` on are declared in: for a define call, its helper and
 * what follows the contract; for a builder called at start, the builder and everything handed to it. */
function filesOf(call: ts.CallExpression, from = 1): string[] {
  const out = [declaringFile(call.expression)];
  const visit = (n: ts.Node): void => {
    // A parameter (start-up's `start`) names a value handed in, not a file: its declaring file is the list's own.
    if (ts.isIdentifier(n) && isParameter(n)) return;
    if (ts.isIdentifier(n) || ts.isPropertyAccessExpression(n)) out.push(declaringFile(n));
    else if (ts.isObjectLiteralExpression(n) || ts.isArrayLiteralExpression(n) || ts.isSpreadElement(n)) n.forEachChild(visit);
    else if (ts.isPropertyAssignment(n)) visit(n.initializer);
  };
  call.arguments.slice(from).forEach(visit);
  return out.filter((f): f is string => f !== null);
}
const defaultArray = (file: string): ts.ArrayLiteralExpression => {
  const src = program.getSourceFile(file);
  const e = src?.statements.find(ts.isExportAssignment)?.expression;
  if (e === undefined || !ts.isArrayLiteralExpression(e)) throw new Error(`${file}: its default export isn't an array of define calls`);
  return e;
};
// The spreads a route file may hold (ADR-001 §8b): defineApproval mounts one approval kind's four routes (list, count, show
// and decide), after its contracts; defineImport one import step's two (start and run), the step its only argument;
// defineExport one start route for each export in its list, a const array its module declares (`routes` 'list').
const SPREADS: Readonly<Record<string, { routes: number | 'list'; from: number }>> = {
  defineApproval: { routes: 4, from: 1 }, defineImport: { routes: 2, from: 0 }, defineExport: { routes: 'list', from: 0 },
};
/** How many routes a spread call mounts: its fixed count, or the length of the array its list argument is declared as. */
function spreadRoutes(call: ts.CallExpression): number | undefined {
  const spread = SPREADS[call.expression.getText()];
  if (spread === undefined) return undefined;
  if (spread.routes !== 'list') return spread.routes;
  const arg = call.arguments[0];
  let s = arg === undefined ? undefined : checker.getSymbolAtLocation(arg);
  if (s !== undefined && s.flags & ts.SymbolFlags.Alias) s = checker.getAliasedSymbol(s);
  const d = s?.declarations?.[0];
  const list = d !== undefined && ts.isVariableDeclaration(d) ? d.initializer : arg;
  if (list === undefined || !ts.isArrayLiteralExpression(list)) throw new Error(`${call.getText()}: its list isn't a declared array`);
  return list.elements.length;
}
/** The arguments that name a route's own code: past the contract, or every one of a defineImport's. */
const ownArgs = (call: ts.CallExpression) => call.arguments.slice(SPREADS[call.expression.getText()]?.from ?? 1);

/** For one list (apiRoutes' or workerJobs' array), each entry's files, in order. A spread of a route or job file opens
 * to its calls, a spread `...defineApproval(contracts, spec)` in it to its four routes and `...defineImport(step)` to its two; a call made at start (`passwordResetEmailJob(start)`) is its builder's files; a spread of what start-up
 * built (`...auth.routes`) is the file declaring it, once for each entry of its runtime list, whose size `built` names
 * by the spread's own text. */
function entriesOf(list: string, built: Readonly<Record<string, number>>): string[][] {
  const fn = program.getSourceFile(list)?.statements.find(ts.isVariableStatement)?.declarationList.declarations[0]?.initializer;
  let body: ts.Node | undefined = fn !== undefined && ts.isArrowFunction(fn) ? fn.body : undefined;
  while (body !== undefined && ts.isParenthesizedExpression(body)) body = body.expression;
  if (body === undefined || !ts.isArrayLiteralExpression(body)) throw new Error(`${list}: not an arrow answering an array`);
  const out: string[][] = [];
  for (const el of body.elements) {
    const target = ts.isSpreadElement(el) ? el.expression : el;
    const file = declaringFile(target);
    // A list built at start (sized from the runtime by name) may be declared in apps/ too: the settings screens' (RAD-132).
    if (ts.isSpreadElement(el) && file !== null && file.startsWith('apps/') && !(target.getText() in built)) {
      for (const entry of defaultArray(file).elements) {
        const call = ts.isSpreadElement(entry) ? entry.expression : entry;
        if (!ts.isCallExpression(call)) throw new Error(`${file}: an entry isn't a define call`);
        const spread = SPREADS[call.expression.getText()];
        const routes = spreadRoutes(call);
        if (!ts.isSpreadElement(entry)) out.push(filesOf(call));
        else if (spread !== undefined && routes !== undefined) for (let n = 0; n < routes; n += 1) out.push(filesOf(call, spread.from));
        else throw new Error(`${file}: a spread entry isn't defineApproval's, defineImport's or defineExport's`);
      }
    } else if (ts.isCallExpression(target)) {
      out.push(filesOf(target, 0));
    } else {
      const size = built[target.getText()];
      if (size === undefined) throw new Error(`${list}: no runtime size given for ${target.getText()}`);
      for (let n = 0; n < size; n += 1) out.push([file ?? list]);
    }
  }
  return out;
}

// RAD-116 (the auditor on #215 and #234): a write route whose service can post a journal entry declares the engine's
// refusals any caller can meet, so they answer 422 by name, never 500. Found by following calls, through the type
// checker, from the route's service into the repo's own functions, to the engine's posting functions.
const ENGINE = 'packages/lib-accounts/src/services/journal.ts';
/** What each of the engine's posting functions may refuse any caller: a reversal takes a switched-off account. */
const ENGINE_ERRORS: Readonly<Record<string, readonly string[]>> = {
  postEntry: ['account_inactive', 'period_locked', 'year_not_open', 'month_filed'],
  postManualJournal: ['account_inactive', 'period_locked', 'year_not_open'],
  reverseEntry: ['period_locked', 'year_not_open', 'month_filed'],
  reverseEntriesOf: ['period_locked', 'year_not_open', 'month_filed'],
  holdPeriod: ['period_locked', 'year_not_open'],
};
/** The engine functions code reaches, following each call into a function, method or arrow declared in the repo. */
function engineCalls(start: ts.Node, out = new Set<string>(), seen = new Set<ts.Node>()): Set<string> {
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const callee = ts.isPropertyAccessExpression(n.expression) ? n.expression.name : n.expression;
      let s = checker.getSymbolAtLocation(callee);
      if (s !== undefined && s.flags & ts.SymbolFlags.Alias) s = checker.getAliasedSymbol(s);
      const d = s?.declarations?.[0];
      const file = d === undefined ? '' : repoPath(d.getSourceFile().fileName);
      const name = s?.getName() ?? '';
      if (file === ENGINE && name in ENGINE_ERRORS) out.add(name);
      else if (d !== undefined && /^(packages|apps)\//.test(file) && !seen.has(d)) {
        seen.add(d);
        const body = ts.isVariableDeclaration(d) ? d.initializer : d;
        if (body !== undefined) visit(body);
      }
    }
    n.forEachChild(visit);
  };
  visit(start);
  return out;
}
/** Each api route's define call (a defineApproval spread is its four routes, a defineImport its two), in mounting order; null where start-up built it. */
function routeCalls(built: Readonly<Record<string, number>>): (ts.CallExpression | null)[] {
  const fn = program.getSourceFile(LISTS.api)?.statements.find(ts.isVariableStatement)?.declarationList.declarations[0]?.initializer;
  let body: ts.Node | undefined = fn !== undefined && ts.isArrowFunction(fn) ? fn.body : undefined;
  while (body !== undefined && ts.isParenthesizedExpression(body)) body = body.expression;
  if (body === undefined || !ts.isArrayLiteralExpression(body)) throw new Error("the api list isn't an array");
  return body.elements.flatMap((el) => {
    const target = ts.isSpreadElement(el) ? el.expression : el;
    const file = declaringFile(target);
    // A list built at start (sized from the runtime by name) may be declared in apps/ too: the settings screens' (RAD-132).
    if (ts.isSpreadElement(el) && file !== null && file.startsWith('apps/') && !(target.getText() in built)) {
      return defaultArray(file).elements.flatMap((entry) => {
        const call = ts.isSpreadElement(entry) ? entry.expression : entry;
        if (!ts.isCallExpression(call)) return [null];
        return ts.isSpreadElement(entry) ? Array.from({ length: spreadRoutes(call) ?? 0 }, () => call) : [call];
      });
    }
    if (ts.isCallExpression(target)) return [target];
    return Array.from({ length: built[target.getText()] ?? 0 }, () => null);
  });
}
/** What a route's service and the rest of its define call reach: its handler, its `before`, an approval's spec. */
const postingOf = (call: ts.CallExpression | null) => {
  const out = new Set<string>();
  for (const arg of call === null ? [] : ownArgs(call)) {
    const s = ts.isIdentifier(arg) ? checker.getSymbolAtLocation(arg) : undefined;
    const d = s !== undefined && s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s).declarations?.[0] : s?.declarations?.[0];
    engineCalls(d ?? arg, out);
  }
  return out;
};

// One cruise from every file named; each entry's reach is what its files lead to.
async function reachOf(entries: string[][]): Promise<string[][]> {
  const config = createRequire(import.meta.url)('../.dependency-cruiser.cjs');
  const roots = [...new Set(entries.flat())];
  const { output } = await cruise(roots, { ...config.options, ruleSet: {} });
  if (typeof output === 'string') throw new Error('expected a cruise result');
  const deps = new Map(output.modules.map((m) => [m.source, m.dependencies.map((d) => d.resolved)]));
  return entries.map((files) => {
    const seen = new Set<string>();
    const todo = [...files];
    while (todo.length > 0) {
      const f = todo.pop() ?? '';
      if (seen.has(f)) continue;
      seen.add(f);
      todo.push(...(deps.get(f) ?? []));
    }
    // lib-common holds no services; every other library reached is.
    return [...new Set([...seen].flatMap((f) => /^packages\/(lib-[a-z]+)\//.exec(f)?.[1] ?? []))]
      .filter((l) => l !== 'lib-common').toSorted();
  });
}

/** Every disagreement between the derived reach and the table. */
function disagreements(found: Readonly<Record<string, readonly string[]>>, table: Readonly<Record<string, readonly string[]>>): string[] {
  const same = (a: readonly string[], b: readonly string[]) => a.join() === [...b].toSorted().join();
  return [
    ...Object.keys(found).filter((k) => !(k in table)).map((k) => `${k}: mounted, but not in ROUTE_REACH`),
    ...Object.keys(table).filter((k) => !(k in found)).map((k) => `${k}: in ROUTE_REACH, but nothing mounts it`),
    ...Object.keys(found).filter((k) => k in table && !same(found[k] ?? [], table[k] ?? []))
      .map((k) => `${k}: reaches ${found[k]?.join(', ') ?? ''}, but ROUTE_REACH says ${table[k]?.join(', ') ?? ''}`),
  ];
}

/** Named database refusals no contract maps, each with why it can't reach a user as a 500 (ADR-005 §9). */
const DB_BACKSTOPS: Record<string, string> = {
  'check_violation:ck_approvals_decided': 'decideApproval answers own_request first; a backstop for a direct write (D-041)',
  'RA006:allocation_payment_not_posted': 'allocatePayment says not_posted first, under the payment’s lock',
  'RA006:allocatable_document_shape': 'raised only by a migration registering a table',
  'RA006:invoice_lines_total': 'postInvoiceNow writes the header from the same figures as its lines (invoice-rules’ totalsOf); a backstop for any other path',
  'RA006:credit_note_lines_total': 'a credit note’s posting writes the header from the same figures as its lines (invoice-rules’ totalsOf); a backstop for any other path',
};

describe('the manifest’s reach', () => {
  const cfg = loadConfig(testSettings(), 'api');
  async function derived(): Promise<Record<string, readonly string[]>> {
    const log = { info: () => undefined, error: () => undefined };
    const auth = await createAuth(cfg, log);
    const clientErrors = createClientErrors(log);
    let routes: readonly Route[];
    try {
      routes = apiRoutes(auth, clientErrors, createEnquiryForm({ outbound: { request: () => Promise.reject(new Error('no network in this test')) }, secret: 'unused' }),
        createCounterForm(() => Promise.resolve(false)));
    } finally {
      await auth.store.stop();
    }
    const jobs: readonly JobDefinition[] = workerJobs({ mailer: { send: async () => undefined }, publicOrigin: cfg.publicOrigin }, NO_PUSH, NO_PUSH);
    const routeFiles = entriesOf(LISTS.api, { 'auth.routes': auth.routes.length, 'clientErrors.routes': clientErrors.routes.length,
      settingsRoutes: settingsRoutes.length, 'enquiryForm.routes': 1, 'counterForm.routes': 5 });
    const jobFiles = entriesOf(LISTS.worker, {});
    expect([routeFiles.length, jobFiles.length]).toEqual([routes.length, jobs.length]);
    const keys = [...routes.map((r) => `${r.contract.method} ${r.contract.path}`), ...jobs.map((j) => j.name)];
    const reach = await reachOf([...routeFiles, ...jobFiles]);
    return Object.fromEntries(keys.map((k, i) => [k, reach[i] ?? []]));
  }

  it('matches what each route and job reaches, line for line', async () => {
    expect(disagreements(await derived(), ROUTE_REACH)).toEqual([]);
  }, 120_000);

  it('reads each route file as the api mounts it, and finds the service’s own file', () => {
    // files.ts's first route is the photo upload, served by lib-platform's files engine.
    const [first] = entriesOf(LISTS.api, { 'auth.routes': 0, 'clientErrors.routes': 0, settingsRoutes: 0, 'enquiryForm.routes': 1, 'counterForm.routes': 5 });
    // A list built at start is sized from the runtime by name, wherever it sits; one with no size is refused.
    expect(() => entriesOf(LISTS.api, {})).toThrow('no runtime size given for enquiryForm.routes');
    expect(first?.some((f) => f.startsWith('packages/lib-platform/src/files/'))).toBe(true);
    expect(readdirSync(join('apps', 'api', 'src', 'routes')).every((f) => f.endsWith('.ts'))).toBe(true);
    // The type checker resolves the route files' symbols on first use: past vitest's 5 s under a full parallel run.
  }, 30_000);

  it('has every write route that can post a journal entry declare the engine’s refusals (the auditor on #215 and #234)', async () => {
    const log = { info: () => undefined, error: () => undefined };
    const auth = await createAuth(cfg, log);
    const clientErrors = createClientErrors(log);
    let routes: readonly Route[];
    try {
      routes = apiRoutes(auth, clientErrors, createEnquiryForm({ outbound: { request: () => Promise.reject(new Error('no network in this test')) }, secret: 'unused' }),
        createCounterForm(() => Promise.resolve(false)));
    } finally {
      await auth.store.stop();
    }
    const calls = routeCalls({ 'auth.routes': auth.routes.length, 'clientErrors.routes': clientErrors.routes.length,
      settingsRoutes: settingsRoutes.length, 'enquiryForm.routes': 1, 'counterForm.routes': 5 });
    expect(calls).toHaveLength(routes.length);
    const posting = calls.map(postingOf);
    const missing = routes.flatMap((r, i) => (r.contract.tx.readOnly ? [] : [...(posting[i] ?? [])]
      .flatMap((fn) => (ENGINE_ERRORS[fn] ?? []).filter((code) => !r.contract.errors.includes(code))
        .map((code) => `${r.contract.method} ${r.contract.path}: reaches ${fn}, but doesn't declare ${code}`))));
    expect([...new Set(missing)]).toEqual([]);
    // A database refusal a contract maps by name (ADR-005 §9) answers one of its declared codes, so none is a 500.
    expect(routes.flatMap((r) => Object.entries(r.contract.dbErrors).filter(([, v]) => !r.contract.errors.includes(v.code))
      .map(([k]) => `${r.contract.method} ${r.contract.path}: ${k} maps to an undeclared code`))).toEqual([]);
    // And each refusal a migration raises by name is mapped by some contract, or is a backstop listed here with why.
    const mapped = new Set(routes.flatMap((r) => Object.keys(r.contract.dbErrors)));
    const migrations = join('packages', 'db', 'migrations');
    const raised = new Set(readdirSync(migrations).filter((f) => f.endsWith('.sql'))
      .flatMap((f) => [...readFileSync(join(migrations, f), 'utf8').matchAll(/ERRCODE = '(\w+)', CONSTRAINT = '(\w+)'/g)].map(([, c, n]) => `${c}:${n}`)));
    expect([...raised].filter((k) => !mapped.has(k) && !(k in DB_BACKSTOPS)).toSorted()).toEqual([]);
    expect(Object.keys(DB_BACKSTOPS).filter((k) => !raised.has(k) || mapped.has(k))).toEqual([]);
    // It finds them: the journal posts, a cancel reverses, a cash approval posts through its spec; each holds the period.
    const at = (key: string) => [...(posting[routes.findIndex((r) => `${r.contract.method} ${r.contract.path}` === key)] ?? [])].toSorted();
    expect([at('POST /journal'), at('POST /payments/:id/cancel'), at('POST /approvals/cash-limit/:id/decision'), at('POST /parties'),
      at('POST /allocations/:id/reverse')])
      .toEqual([['holdPeriod', 'postManualJournal'], ['holdPeriod', 'reverseEntry'], ['holdPeriod', 'postEntry'], [], ['holdPeriod']]);
  }, 120_000);

  it('counts a module library a file reaches, and never lib-common', async () => {
    expect(await reachOf([['packages/lib-sales/src/index.ts'], ['packages/lib-common/src/index.ts'], ['packages/lib-platform/src/route.ts']]))
      .toEqual([['lib-accounts', 'lib-crm', 'lib-gst', 'lib-integrations', 'lib-platform', 'lib-sales', 'lib-stock'], [], ['lib-platform']]);
  }, 120_000);

  // RC-153: the sweep must notice a reach that's new or gone. Each case tampers with a copy of what was found.
  it.each([
    ['a route reaching another module', (m: Record<string, readonly string[]>) => ({ ...m, 'GET /me': ['lib-crm', 'lib-platform'] })],
    ['a reach that stopped', (m: Record<string, readonly string[]>) => ({ ...m, 'platform.export': [] })],
    ['a new route with no line', (m: Record<string, readonly string[]>) => ({ ...m, 'POST /sales/invoices': ['lib-sales'] })],
  ])('fails on %s', async (_, tamper) => {
    expect(disagreements(tamper(await derived()), ROUTE_REACH)).toHaveLength(1);
  }, 120_000);
});
