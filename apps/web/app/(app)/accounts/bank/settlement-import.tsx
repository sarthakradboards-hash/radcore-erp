'use client';
// A settlement report upload (RAD-201, ADR-013 §8): a card machine's or the store's payouts as a CSV or Excel file, booked by the worker,
// all or nothing. The file goes up as a statement does (StatementFile); the result is polled, and what could not be booked is held
// in the list below. Under bank:reconcile and statement_files:write, which the page checks.
import { formatMoney, formatMoment } from '@radcore/lib-common';
import { getSettlementImport, importSettlements, listHeldPayouts, listSettlementImports, SETTLEMENT_SOURCES } from '@radcore/lib-sales/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { z } from 'zod';
import { RadioField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { ApiError } from '../../../../lib/api-client.ts';
import { keyOf, useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { previewCsv, type Preview } from './settlement-preview.ts';
import { StatementFile } from './statement-file.tsx';
import { BANK_MESSAGES, importWhenChecked } from './statement-values.ts';

const schema = z.object({ source: z.enum(SETTLEMENT_SOURCES, t('books.settle.err.source')), fileId: z.string().min(1, t('books.settle.err.file')) });

/** Where an import stands, polled while the worker reads it, then said in plain words; every refused row is listed. */
function Result({ id }: { id: string }) {
  const [settled, setSettled] = useState(false);
  const q = useApiQuery(getSettlementImport, { id }, settled ? {} : { refetchInterval: 2000 });
  const client = useQueryClient();
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const i = q.data;
  if (!settled && i !== undefined && i.status !== 'queued') setSettled(true);
  // Held payouts and the list are in only now, well after the POST answered.
  useEffect(() => {
    if (!settled) return;
    for (const c of [listHeldPayouts, listSettlementImports]) void client.invalidateQueries({ queryKey: keyOf(c) });
    heading.current?.focus();
  }, [settled, client]);
  if (i === undefined && q.error !== null) {
    return (
      <div role="alert" className="kit-form-alert">
        <p>{t('books.settle.err.status')}</p>
        <button type="button" className="kit-button" onClick={() => void q.refetch()}>{t('books.settle.err.retry')}</button>
      </div>
    );
  }
  if (i === undefined) return <p>{t('loading')}</p>;
  return (
    <section aria-labelledby={headingId}>
      <h3 id={headingId} ref={heading} tabIndex={-1}>{t('books.settle.heading', { when: formatMoment(i.createdAt) })}</h3>
      <p role="status">{t(`books.settle.status.${i.status}`)}</p>
      {i.status === 'imported' ? (
        <p>{t('books.settle.counts', { booked: String(i.booked ?? 0), held: String(i.held ?? 0), present: String(i.present ?? 0) })}</p>
      ) : null}
      {i.status === 'imported' && (i.present ?? 0) > 0 ? <p className="kit-hint">{t('books.settle.present.note')}</p> : null}
      {i.refusals.length === 0 ? null : (
        <div className="kit-table">
          <div className="kit-table-scroll" role="region" aria-label={t('books.bank.refusals')} tabIndex={0}>
            <table>
              <caption>{t('books.bank.refusals')}</caption>
              <thead><tr>
                <th scope="col">{t('books.bank.col.row')}</th><th scope="col">{t('books.bank.col.column')}</th><th scope="col">{t('books.bank.col.problem')}</th>
              </tr></thead>
              <tbody>
                {i.refusals.map((r, n) => (
                  <tr key={`${r.row}-${r.column}-${n}`}>
                    <td>{r.row === 0 ? t('books.bank.wholeFile') : String(r.row)}</td><td>{r.column}</td><td>{r.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}

type Step = { values: { source: 'card' | 'shopify'; fileId: string }; name: string; preview: Preview };

/** The file read before anything is booked: which kind, how many rows and what they add up to, then booking it or choosing again. */
function Check({ step, onBooked, onAgain }: { step: Step; onBooked: (id: string) => void; onAgain: () => void }) {
  const start = useApiMutation(importSettlements);
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [state, setState] = useState<{ busy: boolean; problem: string }>({ busy: false, problem: '' });
  useEffect(() => { heading.current?.focus(); }, []);
  const { source } = step.values;
  const book = async () => {
    setState({ busy: true, problem: '' });
    try {
      onBooked((await importWhenChecked(() => start.submit(step.values))).id);
    } catch (e) {
      setState({ busy: false, problem: e instanceof ApiError ? (BANK_MESSAGES[e.code] ?? e.envelope.issues[0]?.message ?? e.envelope.message) : t('books.bank.file.err.offline') });
    }
  };
  return (
    <section aria-labelledby={headingId}>
      <h3 id={headingId} ref={heading} tabIndex={-1}>{t('books.settle.check')}</h3>
      <p>{t(`books.settle.check.${source}`, { name: step.name })}</p>
      <p>{step.preview === null ? t('books.settle.check.noRows')
        : t(step.preview.rows === 1 ? 'books.settle.check.rows.one' : 'books.settle.check.rows.many', { n: String(step.preview.rows), net: formatMoney(step.preview.net), fee: formatMoney(step.preview.fee) })}</p>
      {state.problem === '' ? null : <p role="alert" className="kit-form-alert">{state.problem}</p>}
      <div className="kit-actions">
        <button type="button" className="kit-button kit-button-primary" disabled={state.busy} onClick={() => void book()}>{t('books.settle.book')}</button>
        <button type="button" className="kit-button" disabled={state.busy} onClick={onAgain}>{t('books.settle.again')}</button>
      </div>
    </section>
  );
}

export function SettlementImport() {
  const headingId = useId();
  const [imports, setImports] = useState<string[]>([]);
  const [round, setRound] = useState(0);
  const [step, setStep] = useState<Step | null>(null);
  const file = useRef<File | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const latest = imports.at(-1);
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} ref={title} tabIndex={-1}>{t('books.settle.title')}</h2>
      <p>{t('books.settle.intro')}</p>
      {step !== null ? <Check step={step} onBooked={(id) => { setImports((was) => [...was, id]); setStep(null); setRound((n) => n + 1); }} onAgain={() => { setStep(null); setRound((n) => n + 1); setTimeout(() => title.current?.focus(), 0); }} /> : (
        /* Keyed by the rounds made, so each starts again with no file. */
        <Form key={round} aria-labelledby={headingId} schema={schema} defaultValues={{ source: '' as 'card', fileId: '' }} saved={false} messages={BANK_MESSAGES}
          onSubmit={async (values) => {
            const f = file.current;
            setStep({ values, name: f?.name ?? '', preview: f !== null && /\.csv$/i.test(f.name) ? previewCsv(await f.text()) : null });
          }}>
          <RadioField name="source" label={t('books.settle.source')} options={SETTLEMENT_SOURCES.map((s) => ({ value: s, label: t(`books.settle.source.${s}`), detail: t(`books.settle.columns.${s}`) }))} />
          <StatementFile label={t('books.settle.file')} onFile={(f) => { file.current = f; }} />
          <SubmitButton>{t('books.settle.submit')}</SubmitButton>
        </Form>
      )}
      {latest === undefined ? null : <Result key={latest} id={latest} />}
    </section>
  );
}
