// The import contracts (RAD-162; ADR-009 §14, ADR-001 §8b), re-exported by lib-platform's contract entry. Like every
// contract file it imports only zod and lib-common (D5), so the browser can load it.
import { defineContract, idString } from '@radcore/lib-common';
import { z } from 'zod';

const read = { readOnly: true, isolation: 'read committed' } as const;
const write = { readOnly: false, isolation: 'read committed' } as const;

/** A problem with the file: the row as a spreadsheet shows it (the header's row is where a missing column is), the
 * column, and what to fix. Row 0 is the file as a whole (it can't be read). */
export const importProblem = z.object({ row: z.number().int().nonnegative(), column: z.string(), message: z.string() });

/**
 * One step of an import, declared in its module's contract.ts (ADR-001 §8b): `step` is `<module>.<name>`, the name in
 * lower-case words joined by hyphens; `perm` runs it, checked again when the job runs. `start`,
 * `POST /imports/<module>/<name>`, queues a run of an uploaded `import` file and answers its id at once:
 * - a dry run (`commit: false`) checks every row and writes nothing, listing each problem by row and column;
 * - a commit (`commit: true`) is refused until a dry run of the same file found no problems (`import_not_dry_run`),
 *   and runs every check again before it writes, all or nothing;
 * - either is refused until the step before it is committed (`import_step_order`);
 * - a commit of a file the step has committed already, or of any file once a once-only step is committed, is refused
 *   (`import_committed`), and two commits of a step take turns, so neither writes twice.
 * `get`, `GET /imports/<module>/<name>/:id`, is the run for the person who started it; anyone else's is not_found.
 * `errors` are the step's own refusals at the start (an import closed after use, say).
 */
export const importContract = <const E extends readonly string[] = []>(step: string, perm: `${string}:${string}`, errors?: E) => {
  if (!/^[a-z]+\.[a-z][a-z0-9-]*$/.test(step)) throw new TypeError(`import step ${step}: name it <module>.<name>`);
  const path = `/imports/${step.replace('.', '/')}`;
  return {
    step, perm,
    start: defineContract({
      method: 'POST', path, auth: 'session', perm, tx: write,
      input: z.object({ fileId: idString(), commit: z.boolean() }), output: z.object({ id: idString() }),
      errors: ['import_not_dry_run', 'import_step_order', 'import_committed', 'wrong_file_kind', 'upload_refused', 'not_ready', ...(errors ?? [])],
    }),
    get: defineContract({
      method: 'GET', path: `${path}/:id`, auth: 'session', perm, tx: read,
      input: z.object({ id: idString() }),
      output: z.object({ id: idString(), commit: z.boolean(), status: z.enum(['queued', 'checked', 'refused', 'committed']),
        rows: z.number().int().nonnegative().nullable(), problems: z.array(importProblem) }),
    }),
  };
};
export type ImportContract = ReturnType<typeof importContract>;
