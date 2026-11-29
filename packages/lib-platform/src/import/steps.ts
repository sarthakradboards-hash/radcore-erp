// The import engine (RAD-162; ADR-009 §14, ADR-001 §8b): a step's file, run dry or committed. A module declares a step
// once, `importOf(c.importParties, Row, { check, write })`; the API's route file spreads `...defineImport(step)` for
// its routes, and the worker's job file has `defineImportJob([...])`, the one `platform.import` job that runs them all.
//   POST /imports/<module>/<name> -> queued -> job: read file, hash it (before) -> header, rows, checks -> checked | refused | committed
// The job reads the file outside its transaction (readTable, in its isolate); then, in one transaction as the person who
// started it, finds the header among the first 20 rows by its column names (GL-053), checks each row, and runs the
// module's checks. A commit runs every check again, since the data may have changed since the dry run, and writes only
// when none fails: any failure commits nothing.
import { createHash } from 'node:crypto';
import { importRuns, platformTx, takeTurns } from '@radcore/db/platform';
import { idString } from '@radcore/lib-common';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { principalId, type Ctx } from '../ctx.ts';
import { AppError } from '../errors.ts';
import { readyFile } from '../files/service.ts';
import { defineJob, type JobDefinition } from '../jobs.ts';
import { defineRoute, type Route } from '../route.ts';
import { checkRows, type RowError } from './cells.ts';
import type { ImportContract } from './contract.ts';
import { readTable } from './isolate.ts';
import { ImportFileError, type Table } from './read.ts';

/** A row as the step's schema parsed it, with its row as a spreadsheet shows it. */
export type ImportRow<R> = { row: number; value: R };

/** A module's step, ready to wire: its contract, its row schema keyed by column name, and its functions. */
export type ModuleImport = {
  readonly step: string;
  readonly perm: string;
  readonly start: ImportContract['start'];
  readonly get: ImportContract['get'];
  /** The step that must be committed before this one runs (`import_step_order`). */
  readonly after?: string;
  /** Committed once only (an opening balance): a second commit of any file is `import_committed`. */
  readonly once?: boolean;
  /** Refuses before anything is read (an import closed after use): at the start, and again in the job. */
  readonly open?: (ctx: Ctx) => Promise<void>;
  /** The file's rows checked and, when committing with no problem, written. */
  readonly run: (ctx: Ctx, t: Table, commit: boolean) => Promise<{ rows: number; problems: RowError[] }>;
};

type StepFns<R> = {
  after?: string;
  once?: boolean;
  open?: (ctx: Ctx) => Promise<void>;
  /** The step's own checks of the parsed rows against the database (a party already there, a total that doesn't tie
   * out), by row and column. Run on a dry run and again on a commit. */
  check: (ctx: Ctx, rows: readonly ImportRow<R>[]) => Promise<RowError[]>;
  /** Writes the rows, in the commit's transaction, once every check passed. */
  write: (ctx: Ctx, rows: readonly ImportRow<R>[]) => Promise<void>;
};

// How far down the header may sit below a file's title lines (GL-053).
const HEADER_WITHIN = 20;
// At most this many problems are kept: enough to fix a file by, never a second copy of it.
const KEEP_PROBLEMS = 200;

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** The table from its header down: the first of its first 20 rows naming every column the step needs, each cell
 * spelled as the schema spells it. With none, the table as read, so checkRows names what's missing. */
export function fromHeader(t: Table, names: readonly string[]): Table {
  const records = [t.header, ...t.rows];
  const at = records.slice(0, HEADER_WITHIN).findIndex((r) => names.every((n) => r.some((c) => same(c, n))));
  if (at < 0) return t;
  const header = (records[at] ?? []).map((c) => names.find((n) => same(c, n)) ?? c.trim());
  return { header, rows: records.slice(at + 1), ...(t.lines === undefined ? {} : { lines: t.lines.slice(at) }) };
}

/** A module's step: its contract, its row schema, and what it checks and writes (ADR-001 §8b). */
export function importOf<S extends z.ZodObject>(contract: ImportContract, schema: S, fns: StepFns<z.output<S>>): ModuleImport {
  const names = Object.keys(schema.shape);
  return Object.freeze({
    step: contract.step, perm: contract.perm, start: contract.start, get: contract.get,
    ...(fns.after === undefined ? {} : { after: fns.after }), ...(fns.open === undefined ? {} : { open: fns.open }),
    ...(fns.once === true ? { once: true } : {}),
    run: async (ctx: Ctx, t: Table, commit: boolean) => {
      const parsed = checkRows(fromHeader(t, names), schema);
      const problems = parsed.errors.length > 0 ? parsed.errors : await fns.check(ctx, parsed.rows);
      if (commit && problems.length === 0) await fns.write(ctx, parsed.rows);
      return { rows: parsed.rows.length, problems };
    },
  });
}

const IMPORT_JOB = { name: 'platform.import',
  input: z.strictObject({ runId: idString(), step: z.string().min(1).max(80), key: z.string().min(1).max(200) }) } as const;
type JobIn = z.output<typeof IMPORT_JOB.input>;

/**
 * Undoes a step's commit whose result a second person turned down (ADR-009 §14's opening balances): its newest committed
 * run becomes refused, with `reason` as the file's problem, so the same file can be imported again and the step after
 * it waits once more. The step's own gate keeps one commit in flight, so the newest is the one decided.
 */
export async function uncommitImport(ctx: Ctx, step: string, reason: string): Promise<void> {
  const tx = platformTx(ctx);
  const [run] = await tx.select({ id: importRuns.id }).from(importRuns).where(and(eq(importRuns.step, step), eq(importRuns.status, 'committed')))
    .orderBy(desc(importRuns.createdAt)).limit(1).for('update');
  if (run === undefined) return;
  await tx.update(importRuns).set({ status: 'refused', problems: [{ row: 0, column: '', message: reason }] }).where(eq(importRuns.id, run.id));
}

/** Whether `step` has a committed run. */
async function committed(ctx: Ctx, step: string): Promise<boolean> {
  const [row] = await platformTx(ctx).select({ id: importRuns.id }).from(importRuns)
    .where(and(eq(importRuns.step, step), eq(importRuns.status, 'committed'))).limit(1);
  return row !== undefined;
}
/** Whether `step` has a committed run of a file with this hash, or of any file when the step is once only. */
async function committedAlready(ctx: Ctx, m: ModuleImport, sha256: string | undefined): Promise<boolean> {
  const [row] = await platformTx(ctx).select({ id: importRuns.id }).from(importRuns)
    .where(and(eq(importRuns.step, m.step), eq(importRuns.status, 'committed'), m.once === true || sha256 === undefined ? undefined
      : eq(importRuns.sha256, sha256))).limit(1);
  return row !== undefined;
}
/** The newest dry run of this file for `step` that found no problems: its file's hash, or undefined. */
async function cleanDryRun(ctx: Ctx, step: string, fileId: string): Promise<string | undefined> {
  const [row] = await platformTx(ctx).select({ sha256: importRuns.sha256 }).from(importRuns)
    .where(and(eq(importRuns.step, step), eq(importRuns.fileId, fileId), eq(importRuns.commit, false), eq(importRuns.status, 'checked')))
    .orderBy(desc(importRuns.createdAt)).limit(1);
  return row?.sha256 ?? undefined;
}
const notDryRun = () => new AppError('import_not_dry_run', 'Do a dry run of this file first, and fix every problem it lists');
const outOfOrder = (after: string) => new AppError('import_step_order', `Commit the import before this one first (${after})`);
const committedTwice = () => new AppError('import_committed', 'This is committed already: a second commit would bring it in twice');

/** Queues a run: the step open, the file a ready upload, the step before it committed, and a commit's dry run clean. */
async function startImport(ctx: Ctx, m: ModuleImport, { fileId, commit }: { fileId: string; commit: boolean }): Promise<{ id: string }> {
  await m.open?.(ctx);
  const file = await readyFile(ctx, 'import', fileId, { wrongKind: ['fileId'] });
  if (m.after !== undefined && !(await committed(ctx, m.after))) throw outOfOrder(m.after);
  if (commit) {
    const sha256 = await cleanDryRun(ctx, m.step, fileId);
    if (sha256 === undefined) throw notDryRun();
    if (await committedAlready(ctx, m, sha256)) throw committedTwice();
  }
  const [row] = await platformTx(ctx).insert(importRuns).values({ step: m.step, fileId, commit }).returning({ id: importRuns.id });
  if (row === undefined) throw new Error(`${m.step}: the run wasn't saved`);
  await ctx.jobs.send(IMPORT_JOB, { runId: row.id, step: m.step, key: file.key });
  return { id: row.id };
}

/** The run, for the person who started it. */
async function runOf(ctx: Ctx, m: ModuleImport, { id }: { id: string }) {
  const [row] = await platformTx(ctx).select({ id: importRuns.id, commit: importRuns.commit, status: importRuns.status, rows: importRuns.rows,
    problems: importRuns.problems }).from(importRuns)
    .where(and(eq(importRuns.id, id), eq(importRuns.step, m.step), eq(importRuns.createdBy, principalId(ctx.principal)))).limit(1);
  if (row === undefined) throw new AppError('not_found', 'There’s no such import');
  return { ...row, status: z.enum(['queued', 'checked', 'refused', 'committed']).parse(row.status), problems: z.array(PROBLEM).parse(row.problems) };
}
const PROBLEM = z.object({ row: z.number(), column: z.string(), message: z.string() });

/** Each step's routes, for the API's route file: its start and its run. */
export const defineImport = (m: ModuleImport): Route[] => [
  defineRoute(m.start, (ctx, input) => startImport(ctx, m, input)),
  defineRoute(m.get, (ctx, input) => runOf(ctx, m, input)),
];

type FileRead = { ok: true; sha256: string; table: Table } | { ok: false; sha256: string | null; message: string };

/**
 * The one `platform.import` job, for the worker's job file. Each step is declared once: a duplicate refuses to start,
 * and an unknown step fails the job, with no fallback permission. A run is its starter's and is done once: a stray or
 * repeated job changes nothing. One retry, so a file that takes the worker down can't crash-loop it; after that the run
 * is refused, never left queued.
 */
export function defineImportJob(steps: readonly ModuleImport[]): JobDefinition {
  const byStep = new Map<string, ModuleImport>();
  for (const m of steps) {
    if (byStep.has(m.step)) throw new Error(`import ${m.step} is declared twice`);
    byStep.set(m.step, m);
  }
  const find = (step: string): ModuleImport => byStep.get(step) ?? ((): never => { throw new Error(`no import step ${step}`); })();
  const refuse = (ctx: Ctx, runId: string, problems: readonly RowError[], o: { sha256?: string | null; rows?: number } = {}) =>
    platformTx(ctx).update(importRuns).set({ status: 'refused', problems: problems.slice(0, KEEP_PROBLEMS), sha256: o.sha256 ?? null,
      rows: o.rows ?? null }).where(eq(importRuns.id, runId));
  return defineJob<JobIn, FileRead>({
    name: IMPORT_JOB.name, input: IMPORT_JOB.input,
    principal: { kind: 'user', perm: (input) => find(input.step).perm },
    tx: { readOnly: false, isolation: 'read committed', statementTimeoutMs: 120_000 },
    retries: 1, timeoutSeconds: 600,
  }, async (ctx, { runId, step }, { before }) => {
    const m = find(step);
    const [run] = await platformTx(ctx).select({ fileId: importRuns.fileId, commit: importRuns.commit, status: importRuns.status,
      createdBy: importRuns.createdBy }).from(importRuns).where(and(eq(importRuns.id, runId), eq(importRuns.step, step))).limit(1).for('update');
    if (run === undefined || run.status !== 'queued' || run.createdBy !== principalId(ctx.principal)) return;
    // A step's commits take turns (auditor-2 on #498): two runs lock different rows, so without this both could check
    // before either writes. The turn is held to the transaction's end, so the one after sees the first committed.
    if (run.commit) await takeTurns(ctx.tx, [`platform.import:${step}`]);
    // The step's own gate again (an import closed since the run was queued), and the order again for a commit.
    try {
      await m.open?.(ctx);
      if (run.commit && m.after !== undefined && !(await committed(ctx, m.after))) throw outOfOrder(m.after);
      // The hash proves it's the file the dry run checked; every check still runs again below.
      if (run.commit && before.ok && (await cleanDryRun(ctx, step, run.fileId)) !== before.sha256) throw notDryRun();
      if (run.commit && before.ok && await committedAlready(ctx, m, before.sha256)) throw committedTwice();
    } catch (e) {
      if (e instanceof AppError) return void await refuse(ctx, runId, [{ row: 0, column: '', message: e.message }], { sha256: before.sha256 });
      throw e;
    }
    if (!before.ok) return void await refuse(ctx, runId, [{ row: 0, column: '', message: before.message }], { sha256: before.sha256 });
    const done = await m.run(ctx, before.table, run.commit);
    if (done.problems.length > 0) return void await refuse(ctx, runId, done.problems, { sha256: before.sha256, rows: done.rows });
    await platformTx(ctx).update(importRuns).set({ status: run.commit ? 'committed' : 'checked', sha256: before.sha256, rows: done.rows, problems: [] })
      .where(eq(importRuns.id, runId));
  }, {
    // Outside the transaction: the file read and hashed, then parsed in the isolate (ADR-003 §7). A file it can't parse
    // is the run's answer; any other failure (the store down) is retried.
    before: async ({ key }, { files }) => {
      const bytes = await files.readFile(key, 'import');
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      try {
        return { ok: true, sha256, table: await readTable(bytes) };
      } catch (e) {
        if (e instanceof ImportFileError) return { ok: false, sha256, message: e.message };
        throw e;
      }
    },
    failed: async (ctx, { runId }) => {
      await platformTx(ctx).update(importRuns).set({ status: 'refused',
        problems: [{ row: 0, column: '', message: 'The file couldn’t be imported. Check it opens, then upload it again.' }] })
        .where(and(eq(importRuns.id, runId), eq(importRuns.status, 'queued')));
    },
  });
}
