'use client';
// The period lock and the financial years (RAD-168 on RAD-157's routes; ADR-009 §6). Under books:lock: the lock moves
// forward or back here once confirmed (D-104), and a reopen is asked for here and decided on the unlock approvals page by
// someone else holding books:unlock (D-06). A year closes in order, with every year-end checklist item ticked. The server checks
// the order, the dates and the books; the screen only offers the likely action and words its refusals.
import { FailedNote } from '../../../../components/ui/page-state.tsx';
import { financialYear, formatDate, formatMoment, indiaDate } from '@radcore/lib-common';
import { askUnlockContract, closeYearContract, getPeriodContract, lockPeriodContract, periodUnlockApproval } from '@radcore/lib-accounts/contract';
import { useId, useState } from 'react';
import { FormDialog } from '../../../../components/ui/dialog/form-dialog.tsx';
import { ConfirmDialog } from '../../admin/shared.tsx';
import { CheckboxesField, TextAreaField, TextField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { Table } from '../../../../components/ui/table/table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { PERIOD_MESSAGES, yearAction, type Year } from './years.ts';

const forwardSchema = lockPeriodContract.input.omit({ was: true });
const askSchema = askUnlockContract.input.omit({ kind: true });
const closeSchema = closeYearContract.input.omit({ start: true });
const blank = { through: '', reason: '' };
// Each change can make the others stale: the lock date, the years' closes, and the queue of requests.
const refresh = [getPeriodContract, periodUnlockApproval.listPending];

/** Moves the lock, forward or back, each once confirmed (D-104). */
function LockForms({ lockedThrough }: { lockedThrough: string | null }) {
  const move = useApiMutation(lockPeriodContract, { invalidates: refresh });
  const forwardId = useId();
  const backId = useId();
  // What is waiting to be confirmed; `round` remounts the forms empty once a move is made.
  const [asking, setAsking] = useState<{ through: string; was: string | null; reason: string } | null>(null);
  const [round, setRound] = useState(0);
  const back = asking !== null && asking.was !== null && asking.through < asking.was;
  const date = asking === null ? '' : formatDate(asking.through);
  const form = (id: string, through: string, hint: string, submit: string) => (
    <Form key={round} schema={forwardSchema} defaultValues={blank} saved={false} messages={PERIOD_MESSAGES} aria-labelledby={id}
      onSubmit={async (v) => { setAsking({ ...v, was: lockedThrough }); }}>
      <TextField name="through" label={through} hint={hint} type="date" />
      <TextAreaField name="reason" label={t('books.reason')} hint={t('books.period.reason.hint')} />
      <div className="kit-actions"><SubmitButton>{submit}</SubmitButton></div>
    </Form>
  );
  return (
    <>
      <section aria-labelledby={forwardId}>
        <h2 id={forwardId}>{t('books.period.forward.title')}</h2>
        {form(forwardId, t('books.period.forward.through'), t('books.period.forward.hint'), t('books.period.forward.submit'))}
      </section>
      <section aria-labelledby={backId}>
        <h2 id={backId}>{t('books.period.back.title')}</h2>
        {form(backId, t('books.period.back.through'), t('books.period.back.hint'), t('books.period.back.submit'))}
      </section>
      <ConfirmDialog open={asking !== null} onOpenChange={(open) => { if (!open) setAsking(null); }} keep messages={PERIOD_MESSAGES}
        title={t(back ? 'books.period.back.confirm' : 'books.period.forward.confirm', { date })}
        body={t(back ? 'books.period.back.confirm.body' : 'books.period.forward.confirm.body')}
        action={t(back ? 'books.period.back.submit' : 'books.period.forward.submit')}
        done={t('books.period.forward.done', { date })} onConfirm={async () => {
          await move.submit(asking!);
          setRound((n) => n + 1);
        }} />
    </>
  );
}

/** Closes a year (F20): the checklist ticked and a reason. */
function CloseDialog({ year, checklist, onDone }: { year: Year; checklist: readonly string[]; onDone: () => void }) {
  const close = useApiMutation(closeYearContract, { invalidates: refresh });
  return (
    <FormDialog onOpenChange={(open) => { if (!open) onDone(); }} title={t('books.period.close.title', { year: year.label })}
      description={t('books.period.close.body')} schema={closeSchema} defaultValues={{ ticks: [], reason: '' }} messages={PERIOD_MESSAGES}
      keep cancel={t('books.period.keep')} action={t('books.period.close.submit')} onSubmit={async (v) => {
        const done = await close.submit({ start: year.start, ...v });
        onDone();
        later(done.entry === null ? t('books.period.close.done', { year: year.label })
          : t('books.period.close.doneEntry', { year: year.label, entry: done.entry }));
      }}>
      <CheckboxesField name="ticks" label={t('books.period.close.ticks')} hint={t('books.period.close.ticks.hint')}
        options={checklist.map((item) => ({ value: item, label: item }))} />
      <TextAreaField name="reason" label={t('books.reason')} hint={t('books.period.reason.hint')} />
    </FormDialog>
  );
}

/** Asks to reopen the latest closed year, with the day inside it the lock goes back to. */
function ReopenDialog({ year, onDone }: { year: Year; onDone: () => void }) {
  const ask = useApiMutation(askUnlockContract, { invalidates: refresh });
  const span = financialYear(year.start);
  return (
    <FormDialog onOpenChange={(open) => { if (!open) onDone(); }} title={t('books.period.reopen.title', { year: year.label })}
      description={t('books.period.reopen.body')} schema={askSchema} defaultValues={blank} messages={PERIOD_MESSAGES} keep cancel={t('books.period.keep')}
      action={t('books.period.reopen.submit')} onSubmit={async (v) => {
        await ask.submit({ kind: 'reopen_year', ...v });
        onDone();
        later(t('books.period.asked'));
      }}>
      <TextField name="through" label={t('books.period.reopen.through')} type="date" min={span.start} max={span.end} />
      <TextAreaField name="reason" label={t('books.reason')} hint={t('books.period.reason.hint')} />
    </FormDialog>
  );
}

function Years({ years, checklist }: { years: readonly Year[]; checklist: readonly string[] }) {
  const [acting, setActing] = useState<{ year: Year; action: 'close' | 'reopen' } | null>(null);
  const today = indiaDate(new Date());
  if (years.length === 0) return <p>{t('books.period.years.empty')}</p>;
  return (
    <>
      <Table caption={t('books.period.years')} rows={years} rowKey={(y) => y.start} columns={[
        { header: t('books.period.col.year'), rowHeader: true, cell: (y) => y.label },
        { header: t('books.period.col.status'), cell: (y) => (y.closed === null ? t('books.period.open')
          : t('books.period.closedBy', { who: y.closed.by.displayName ?? t('books.period.someone'), when: formatMoment(y.closed.at) })) },
        { header: t('books.period.col.actions'), cell: (y) => {
          const action = yearAction(years, y.start, today);
          return action === null ? null : (
            <button type="button" className="kit-button" onClick={() => setActing({ year: y, action })}>
              {t(action === 'close' ? 'books.period.close' : 'books.period.reopen', { year: y.label })}
            </button>
          );
        } },
      ]} />
      {acting?.action === 'close' ? <CloseDialog key={acting.year.start} year={acting.year} checklist={checklist} onDone={() => setActing(null)} /> : null}
      {acting?.action === 'reopen' ? <ReopenDialog key={acting.year.start} year={acting.year} onDone={() => setActing(null)} /> : null}
    </>
  );
}

export default function PeriodPage() {
  const mayLock = useMe().permissions.includes('books:lock');
  const q = useApiQuery(getPeriodContract, {}, { enabled: mayLock });
  const p = q.data;
  const body = !mayLock ? <p>{t('books.period.none')}</p>
    : q.error !== null ? (
      <FailedNote error={q.error} retry={q.refetch} />
    )
    : p === undefined ? <p>{t('loading')}</p>
    : (
      <>
        <dl className="admin-facts" aria-label={t('books.period.facts')}>
          <dt>{t('books.period.lockedThrough')}</dt>
          <dd>{p.lockedThrough === null ? t('books.period.notLocked') : formatDate(p.lockedThrough)}</dd>
        </dl>
        <LockForms lockedThrough={p.lockedThrough} />
        <h2>{t('books.period.years')}</h2>
        <Years years={p.years} checklist={p.checklist} />
      </>
    );
  return (
    <>
      <h1>{t('books.period.title')}</h1>
      <p>{t('books.period.intro')}</p>
      {body}
    </>
  );
}
