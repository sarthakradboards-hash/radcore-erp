'use client';
// A settlement report upload (RAD-201, ADR-013 §8): a card machine's or the store's payouts as a CSV or Excel file, booked by the worker,
// all or nothing. The file goes up as a statement does (StatementFile); the result is polled, and what could not be booked is held
// in the list below. Under bank:reconcile and statement_files:write, which the page checks.
import { formatMoment } from '@radcore/lib-common';
import { getSettlementImport, importSettlements, listHeldPayouts, SETTLEMENT_SOURCES } from '@radcore/lib-sales/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { z } from 'zod';
import { RadioField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { keyOf, useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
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
  // Held payouts are in only now, well after the POST answered.
  useEffect(() => { if (settled) { void client.invalidateQueries({ queryKey: keyOf(listHeldPayouts) }); heading.current?.focus(); } }, [settled, client]);
  if (q.error !== null) return <p role="alert" className="kit-form-alert">{t('error.title')}</p>;
  if (i === undefined) return <p>{t('loading')}</p>;
  return (
    <section aria-labelledby={headingId}>
      <h3 id={headingId} ref={heading} tabIndex={-1}>{t('books.settle.heading', { when: formatMoment(i.createdAt) })}</h3>
      <p role="status">{t(`books.settle.status.${i.status}`)}</p>
      {i.status === 'imported' ? (
        <p>{t('books.settle.counts', { booked: String(i.booked ?? 0), held: String(i.held ?? 0), present: String(i.present ?? 0) })}</p>
      ) : null}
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

export function SettlementImport() {
  const headingId = useId();
  const start = useApiMutation(importSettlements);
  const [imports, setImports] = useState<string[]>([]);
  const latest = imports.at(-1);
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId}>{t('books.settle.title')}</h2>
      <p>{t('books.settle.intro')}</p>
      {/* Keyed by the imports made, so each starts again with no file. */}
      <Form key={imports.length} aria-labelledby={headingId} schema={schema} defaultValues={{ source: '' as 'card', fileId: '' }} saved={false} messages={BANK_MESSAGES}
        onSubmit={async (v) => {
          const { id } = await importWhenChecked(() => start.submit(v));
          setImports((was) => [...was, id]);
        }}>
        <RadioField name="source" label={t('books.settle.source')} options={SETTLEMENT_SOURCES.map((s) => ({ value: s, label: t(`books.settle.source.${s}`), detail: t(`books.settle.columns.${s}`) }))} />
        <StatementFile label={t('books.settle.file')} />
        <SubmitButton>{t('books.settle.submit')}</SubmitButton>
      </Form>
      {latest === undefined ? null : <Result key={latest} id={latest} />}
    </section>
  );
}
