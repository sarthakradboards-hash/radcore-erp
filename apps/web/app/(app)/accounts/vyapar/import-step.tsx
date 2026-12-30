'use client';
// One step of the move from Vyapar (RAD-170; ADR-001 §8b's import engine): the file goes straight to the bucket as an
// `import` file, a dry run lists every problem by row and column, and only a run that found none offers the import,
// which the server checks again and writes all or nothing. The worker does each run, so the screen polls it. No route
// lists past runs, so a reload starts again; the server refuses a file imported already (`import_committed`).
import { importFiles, type ImportContract } from '@radcore/lib-platform/contract';
import { useId, useRef, useState, type ReactNode } from 'react';
import { useController, useFormContext } from 'react-hook-form';
import type { z } from 'zod';
import { Form, SubmitButton, useFieldName } from '../../../../components/ui/form/form.tsx';
import { ApiError } from '../../../../lib/api-client.ts';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { BucketRefused, postToBucket } from '../../../../lib/files/post-to-bucket.ts';
import { t } from '../../../../lib/i18n/index.ts';
import '../../../../components/ui/table/table.css';
import { ConfirmDialog } from '../../admin/shared.tsx';
import { importWhenChecked, uploadType } from '../bank/statement-values.ts';
import { checkedEmpty, fileSchema, importable, importLabel, IMPORT_MESSAGES, PROBLEMS_KEPT, statusText } from './import-values.ts';

/** The import kind's limit (lib-platform's file kinds), checked here too so a big file is refused before it's sent. */
const MAX_BYTES = 25 * 1024 * 1024;

type Started = { id: string; commit: boolean; fileId: string; name: string };
type Problem = z.output<ImportContract['get']['output']>['problems'][number];

/** The file: chosen and sent straight to the bucket. Choosing another drops the last one and its run at once, so
 * neither a check nor an import is ever of a file other than the one shown. `field`: the form's field for the file's
 * id; `name`: the chosen file's own name. */
export function ImportFile({ label, name, locked, onChosen, field = 'fileId', columns }: {
  label: string; name: string; locked: boolean; onChosen: (name: string) => void; field?: string; columns?: string;
}) {
  // Tells the form this box shows the field's problem; unnamed, the form says it "cannot save" (e2e on #536).
  useFieldName(field);
  const inputId = useId();
  const errorId = useId();
  const { control, setValue, getFieldState, formState } = useFormContext();
  // Registered with the box's ref, so a refused check focuses it.
  const { field: { value: fileId, ref } } = useController({ control, name: field });
  const start = useApiMutation(importFiles.startUpload);
  const confirm = useApiMutation(importFiles.confirmUpload);
  const [state, setState] = useState<{ busy: boolean; problem: string }>({ busy: false, problem: '' });
  const add = async (file: File) => {
    setValue(field, '');
    onChosen(file.name);
    const kind = uploadType(file, MAX_BYTES);
    if ('problem' in kind) {
      setState({ busy: false, problem: t(`books.vyapar.file.err.${kind.problem}`) });
      return;
    }
    setState({ busy: true, problem: '' });
    try {
      const { id, url, fields } = await start.submit({ filename: file.name, contentType: kind.contentType });
      await postToBucket(url, fields, file);
      await confirm.submit({ id });
      setValue(field, id, { shouldDirty: true, shouldValidate: true });
      setState({ busy: false, problem: '' });
    } catch (e) {
      setState({ busy: false, problem: e instanceof BucketRefused ? t('books.vyapar.file.err.bucket')
        : e instanceof ApiError ? (IMPORT_MESSAGES[e.code] ?? e.envelope.issues[0]?.message ?? e.envelope.message)
        : t('books.vyapar.file.err.offline') });
    }
  };
  const missing = getFieldState(field, formState).error?.message;
  const blocked = state.busy || formState.isSubmitting || locked;
  return (
    <div className="kit-field">
      <label htmlFor={inputId}>{label}</label>
      {columns === undefined ? null : <p className="kit-hint">{columns}</p>}
      <p className="kit-hint">{fileId === '' ? t('books.vyapar.file.hint') : t('books.vyapar.file.uploaded', { name })}</p>
      {/* aria-disabled, not disabled, which would drop focus to the body mid-upload (e2e on #536). */}
      <input id={inputId} ref={ref} type="file" accept=".csv,.xlsx" aria-disabled={blocked || undefined} aria-invalid={missing !== undefined}
        aria-describedby={missing === undefined ? undefined : errorId} onClick={(e) => { if (blocked) e.preventDefault(); }}
        // Emptied once read, so the same file, corrected and saved under its own name, can be chosen again. A file
        // dropped on the box while blocked is ignored.
        onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (f !== undefined && !blocked) void add(f); }} />
      {state.busy ? <p role="status">{t('books.vyapar.file.uploading')}</p> : null}
      {state.problem === '' ? null : <p role="alert" className="kit-form-alert">{state.problem}</p>}
      {/* Under an upload's own problem too, so a press of "Check the file" always answers. */}
      {missing === undefined ? null : <p id={errorId} className="kit-field-error">{missing}</p>}
    </div>
  );
}

function Problems({ problems }: { problems: readonly Problem[] }) {
  return (
    <div className="kit-table">
      <div className="kit-table-scroll" role="region" aria-label={t('books.vyapar.problems')} tabIndex={0}>
        <table>
          <caption>{t('books.vyapar.problems')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('books.vyapar.col.row')}</th>
              <th scope="col">{t('books.vyapar.col.column')}</th>
              <th scope="col">{t('books.vyapar.col.problem')}</th>
            </tr>
          </thead>
          <tbody>
            {problems.map((p, n) => (
              <tr key={`${p.row}-${p.column}-${n}`}>
                <td>{p.row === 0 ? t('books.vyapar.wholeFile') : String(p.row)}</td>
                <td>{p.column}</td>
                <td>{p.message}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {problems.length < PROBLEMS_KEPT ? null : <p>{t('books.vyapar.problems.first', { n: String(PROBLEMS_KEPT) })}</p>}
    </div>
  );
}

/** `fileLabel` and `checkLabel` name the step's own controls, as the page holds more than one step. `children`: what the
 * step's file holds. `done`: what to say once it's imported, with where to see it. `words`: for a step whose import doesn't
 * post at once (opening stock waits for its approval), what the question and the finished run say instead. */
export function ImportStep({ step, title, fileLabel, checkLabel, done, children, words, refusals, none }: {
  step: ImportContract; title: string; fileLabel: string; checkLabel: string; done: ReactNode; children: ReactNode;
  words?: { ask: (name: string) => string; committed: string };
  /** A step's own wording for a refusal, over the shared one. */
  refusals?: Partial<Record<string, string>>;
  /** For a step where a file with no rows is itself an answer: what a clean check of one says, offers and asks, and what
   * its finished run says. */
  none?: { checked: string; action: string; title: string; ask: (name: string) => string; committed: string };
}) {
  const messages = { ...IMPORT_MESSAGES, ...refusals };
  const headingId = useId();
  const runId = useId();
  const check = useApiMutation(step.start);
  const commit = useApiMutation(step.start);
  const [name, setName] = useState('');
  const [started, setStarted] = useState<Started | null>(null);
  const [settledId, setSettledId] = useState('');
  const [asking, setAsking] = useState(false);
  const settled = started !== null && settledId === started.id;
  const q = useApiQuery(step.get, { id: started?.id ?? '' }, { enabled: started !== null, ...(settled ? {} : { refetchInterval: 2000 }) });
  const run = started === null ? undefined : q.data;
  // Polling stops once the worker has settled it (state set while rendering, React's pattern for state derived from a prop).
  if (run !== undefined && !settled && run.status !== 'queued') setSettledId(run.id);
  // An import's outcome would be lost from the screen if another file were chosen while it runs.
  const importing = started?.commit === true && !settled;
  const rows = run === undefined ? 0 : importable(run);
  const empty = run !== undefined && checkedEmpty(run) ? none : undefined;
  const action = empty?.action ?? importLabel(rows);
  // The import button goes as the import starts, so focus goes to the run's heading, not the body.
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId}>{title}</h2>
      {children}
      <Form aria-labelledby={headingId} schema={fileSchema} defaultValues={{ fileId: '' }} saved={false} repeats messages={messages}
        onSubmit={async ({ fileId }) => {
          const { id } = await importWhenChecked(() => check.submit({ fileId, commit: false }));
          setStarted({ id, commit: false, fileId, name });
        }}>
        <ImportFile label={fileLabel} name={name} locked={importing} onChosen={(chosen) => { setName(chosen); setStarted(null); }} />
        <SubmitButton disabled={importing}>{checkLabel}</SubmitButton>
      </Form>
      {started === null ? null : (
        <section aria-labelledby={runId}>
          <h3 id={runId} ref={heading} tabIndex={-1}>{t(`books.vyapar.run.${started.commit ? 'commit' : 'check'}`, { name: started.name })}</h3>
          <p role="status">{run?.status === 'committed' && words !== undefined ? (run.rows === 0 && none !== undefined ? none.committed : words.committed)
            : empty?.checked ?? statusText(run ?? { status: 'queued', commit: started.commit, rows: null })}</p>
          {q.error === null || settled ? null : <p role="alert" className="kit-form-alert">{t('books.vyapar.unread')}</p>}
          {run === undefined || run.problems.length === 0 ? null : <Problems problems={run.problems} />}
          {rows === 0 && empty === undefined ? null : (
            <div className="kit-actions">
              <button type="button" className="kit-button kit-button-primary" onClick={() => setAsking(true)}>{action}</button>
            </div>
          )}
          {run?.status !== 'committed' ? null : done}
          <ConfirmDialog open={asking} onOpenChange={setAsking} messages={messages} title={empty?.title ?? t('books.vyapar.import.title')}
            body={empty?.ask(started.name) ?? words?.ask(started.name) ?? t('books.vyapar.import.body', { name: started.name })}
            action={action} done={t('books.vyapar.import.started')}
            onConfirm={async () => {
              const { id } = await commit.submit({ fileId: started.fileId, commit: true });
              setStarted({ ...started, id, commit: true });
              setTimeout(() => heading.current?.focus(), 0);
            }} />
        </section>
      )}
    </section>
  );
}
