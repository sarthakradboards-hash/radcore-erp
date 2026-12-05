'use client';
// The job card's Estimate tab (W5 RAD-184, estimates:read to see prices, estimates:write to work them): the lines priced in
// `quote`, sent to the customer (frozen), revised before an answer, answered for them (phone or in person), or the job found
// not worth repairing. The card (getJob) refreshes with every save, since a move changes its status.
import { formatMoney } from '@radcore/lib-common';
import { answerEstimate, getEstimate, getJob, markNotWorthRepairing, putEstimate, reviseEstimate, sendEstimate } from '@radcore/lib-service/contract';
import { useState } from 'react';
import { z } from 'zod';
import { Dialog } from '../../../../../components/ui/dialog/dialog.tsx';
import { FormActions } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { SelectField, TextAreaField } from '../../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../../components/ui/form/form.tsx';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { ApiError } from '../../../../../lib/api-client.ts';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../../lib/i18n/index.ts';

const refresh = [getJob, getEstimate] as const;
const MESSAGES: Partial<Record<string, string>> = {
  wrong_status: t('estimate.err.wrong_status'), not_a_part: t('service.err.not_a_part'), empty_estimate: t('estimate.err.empty'),
  version_changed: t('estimate.err.version_changed'),
};
type Row = { kind: 'part' | 'service'; itemId: string | null; description: string | null; count: number; rate: string; warranty: boolean; name: string };
const errorText = (e: unknown) => MESSAGES[(e as { code?: string }).code ?? ''] ?? t('service.err.unknown');

const answerSchema = z.object({ how: z.enum(['phone', 'in_person']), result: z.enum(['approved', 'declined']), reason: z.string().trim().max(500) })
  .refine((v) => v.result === 'approved' || v.reason !== '', { path: ['reason'], message: t('estimate.answer.reasonNeeded') });
const reasonSchema = z.object({ reason: markNotWorthRepairing.input.shape.reason });

/** The lines being priced: held here until saved, since each save sends them whole. */
function Editor({ id, version, start }: { id: string; version: number | null; start: Row[] }) {
  const [rows, setRows] = useState<Row[]>(start);
  const [words, setWords] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const save = useApiMutation(putEstimate, { invalidates: refresh });
  const send = useApiMutation(sendEstimate, { invalidates: refresh });
  const body = () => ({ id, lines: rows.map((l) => ({ kind: l.kind, itemId: l.itemId, description: l.description, count: l.count, rate: l.rate, warranty: l.warranty })) });
  const set = (n: number, change: Partial<Row>) => setRows(rows.map((r, i) => (i === n ? { ...r, ...change } : r)));
  const run = async (go: () => Promise<unknown>, done: string) => {
    setError(null);
    try {
      await go();
      later(done);
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <>
      {error === null ? null : <div role="alert" className="kit-form-alert">{error}</div>}
      <p className="kit-field-hint">{version === null ? t('estimate.draft.new') : t('estimate.draft.version', { n: String(version) })}</p>
      <ul className="kit-list">
        {rows.map((r, n) => (
          <li key={n}>
            {r.name}{' '}
            <label>{t('estimate.count', { name: r.name })}{' '}
              <input type="number" min={1} max={99} value={r.count} onChange={(e) => set(n, { count: Math.max(1, Math.min(99, Math.trunc(Number(e.target.value)))) })} /></label>{' '}
            <label>{t('estimate.rate', { name: r.name })}{' '}
              <input type="text" inputMode="decimal" value={r.rate} onChange={(e) => set(n, { rate: e.target.value, warranty: r.warranty && e.target.value.trim() === '0' })} /></label>{' '}
            <label><input type="checkbox" checked={r.warranty} onChange={(e) => set(n, e.target.checked ? { warranty: true, rate: '0' } : { warranty: false })} /> {t('estimate.warranty')}</label>{' '}
            <button type="button" className="kit-button" aria-label={t('estimate.remove', { name: r.name })} onClick={() => setRows(rows.filter((_, i) => i !== n))}>{t('estimate.removeShort')}</button>
          </li>
        ))}
      </ul>
      <label>{t('estimate.service.add')}{' '}
        <input type="text" maxLength={100} value={words} onChange={(e) => setWords(e.target.value)} /></label>{' '}
      <button type="button" className="kit-button" aria-disabled={words.trim() === ''}
        onClick={() => { if (words.trim() !== '') { setRows([...rows, { kind: 'service', itemId: null, description: words.trim(), count: 1, rate: '0', warranty: false, name: words.trim() }]); setWords(''); } }}>
        {t('estimate.service.addButton')}
      </button>
      <div className="kit-actions">
        <button type="button" className="kit-button" aria-disabled={save.isPending} onClick={() => void run(() => save.submit(body()), t('estimate.saved'))}>{t('estimate.save')}</button>
        <button type="button" className="kit-button kit-button-primary" aria-disabled={send.isPending || rows.length === 0}
          onClick={() => void run(async () => { await save.submit(body()); await send.submit({ id }); }, t('estimate.sent'))}>{t('estimate.send')}</button>
        <button type="button" className="kit-button" onClick={() => setAsking(true)}>{t('estimate.notWorth')}</button>
      </div>
      <Dialog open={asking} onOpenChange={setAsking} title={t('estimate.notWorth')} description={t('estimate.notWorth.body')}>
        <NotWorthForm id={id} done={() => setAsking(false)} />
      </Dialog>
    </>
  );
}

function NotWorthForm({ id, done }: { id: string; done: () => void }) {
  const mutate = useApiMutation(markNotWorthRepairing, { invalidates: refresh });
  return (
    <Form schema={reasonSchema} saved={false} messages={MESSAGES} defaultValues={{ reason: '' }}
      onSubmit={async (v) => { await mutate.submit({ id, ...v }); done(); later(t('estimate.notWorth.done')); }}>
      <TextAreaField name="reason" label={t('estimate.notWorth.reason')} />
      <FormActions cancel={t('workshop.cancel')} submit={t('estimate.notWorth')} />
    </Form>
  );
}

/** A sent estimate: revise it, or record the customer's answer to this version. */
function Answer({ id, version }: { id: string; version: number }) {
  const revise = useApiMutation(reviseEstimate, { invalidates: refresh });
  const answer = useApiMutation(answerEstimate, { invalidates: refresh });
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      {error === null ? null : <div role="alert" className="kit-form-alert">{error}</div>}
      <button type="button" className="kit-button" onClick={() => { setError(null); revise.submit({ id }).then(() => later(t('estimate.revised')), (e: unknown) => setError(errorText(e))); }}>{t('estimate.revise')}</button>
      <h2>{t('estimate.answer.title')}</h2>
      <Form schema={answerSchema} saved={false} messages={MESSAGES} defaultValues={{ how: 'phone', result: 'approved', reason: '' }}
        onSubmit={async (v) => {
          await answer.submit({ id, version, how: v.how, answer: v.result === 'approved' ? { result: 'approved' } : { result: 'declined', reason: v.reason } });
          later(t('estimate.answer.done'));
        }}>
        <SelectField name="how" label={t('estimate.answer.how')} options={[{ value: 'phone', label: t('estimate.how.phone') }, { value: 'in_person', label: t('estimate.how.in_person') }]} />
        <SelectField name="result" label={t('estimate.answer.result')} options={[{ value: 'approved', label: t('estimate.result.approved') }, { value: 'declined', label: t('estimate.result.declined') }]} />
        <TextAreaField name="reason" label={t('estimate.answer.reason')} />
        <SubmitButton>{t('estimate.answer.submit')}</SubmitButton>
      </Form>
    </>
  );
}

export function EstimateTab({ id, status }: { id: string; status: string }) {
  const may = useMe().permissions.includes('estimates:write');
  const q = useApiQuery(getEstimate, { id });
  const data = q.data;
  if (data === undefined) {
    return q.error === null ? <p role="status">{t('loading')}</p>
      : <p role="alert" className="admin-notice">{q.error instanceof ApiError ? q.error.envelope.message : t('jobs.err.offline')}</p>;
  }
  const rows: Row[] = data.lines.map((l) => ({ kind: l.kind, itemId: l.itemId, description: l.description, count: l.count, rate: l.rate, warranty: l.warranty, name: l.name }));
  const editing = may && status === 'quote';
  return (
    <>
      {editing ? <Editor key={`${String(data.version)}-${data.status ?? ''}`} id={id} version={data.version} start={rows} /> : (
        <>
          {data.lines.length === 0 ? <p>{t('estimate.none')}</p> : (
            <ul>{data.lines.map((l, n) => <li key={n}>{t('estimate.line', { name: l.name, n: String(l.count), amount: formatMoney(l.amount) })}{l.warranty ? ` ${t('estimate.warranty.tag')}` : ''}</li>)}</ul>
          )}
          {data.lines.length === 0 ? null : <p><strong>{t('estimate.total', { total: formatMoney(data.total) })}</strong></p>}
          {data.status === null ? null : <p>{t(`estimate.status.${data.status}` as MessageKey, { n: String(data.version ?? '') })}</p>}
          {data.answer === null ? null : <p>{t(`estimate.answered.${data.answer.how}` as MessageKey)}{data.answer.reason === null ? '' : `: ${data.answer.reason}`}</p>}
          {may && status === 'approval' && data.version !== null ? <Answer id={id} version={data.version} /> : null}
        </>
      )}
      {editing && data.lines.length > 0 ? <p><strong>{t('estimate.total', { total: formatMoney(data.total) })}</strong></p> : null}
    </>
  );
}
