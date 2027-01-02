'use client';
// The job card's Estimate tab (W5 RAD-184, estimates:read to see prices, estimates:write to work them): the lines priced in
// `quote`, sent to the customer (frozen), revised before an answer, answered for them (phone or in person), or the job found
// not worth repairing. The card (getJob) refreshes with every save, since a move changes its status.
import { FailedNote } from '../../../../../components/ui/page-state.tsx';
import { asPrice, formatMoney } from '@radcore/lib-common';
import { answerEstimate, getEstimate, getJob, getJobSupply, getJobWork, markNotWorthRepairing, putEstimate, reviseEstimate, sendEstimate } from '@radcore/lib-service/contract';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useWatch } from 'react-hook-form';
import { z } from 'zod';
import { Dialog } from '../../../../../components/ui/dialog/dialog.tsx';
import { FormActions } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { InlineLines, LineAmount, RemoveLine } from '../../../../../components/ui/record/inline-lines.tsx';
import { plainAmount, SelectField, TextAreaField } from '../../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../../components/ui/form/form.tsx';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { stillKey } from '../../../../../lib/still-key.ts';
import { t, type MessageKey } from '../../../../../lib/i18n/index.ts';

const refresh = [getJob, getEstimate, getJobSupply] as const; // the Parts tab reads what is approved
const MESSAGES: Partial<Record<string, string>> = {
  wrong_status: t('estimate.err.wrong_status'), not_a_part: t('service.err.not_a_part'), empty_estimate: t('estimate.err.empty'),
  version_changed: t('estimate.err.version_changed'), not_a_charge: t('estimate.err.not_a_charge'),
};
type Row = { kind: 'part' | 'service'; itemId: string; count: number; rate: string; warranty: boolean; name: string; noListRate?: boolean };
type Gst = z.output<typeof getEstimate.output>['gst'];

/** GST and the total with it, worked out by the server as the invoice window works it (W3). */
function WithGst({ gst }: { gst: Gst }) {
  return gst === null ? null : (
    <>
      <p className="record-total">{t('estimate.gst', { amount: formatMoney(gst.tax) })}</p>
      {/[1-9]/.test(gst.roundOff) ? <p className="record-total">{t('estimate.roundOff', { amount: formatMoney(gst.roundOff) })}</p> : null}
      <p className="record-total"><strong>{t('estimate.withGst', { total: formatMoney(gst.total) })}</strong></p>
    </>
  );
}

/** Said to staff before the bill asks for it (W11): the rule itself is the bill's. */
function NoListNote({ lines }: { lines: readonly { noListRate: boolean }[] }) {
  const may = useMe().permissions.includes('prices:write');
  return lines.some((l) => l.noListRate) ? (
    <p className="kit-field-hint">{t('estimate.needsApproval')} {may ? <Link href="/admin/price-lists">{t('estimate.priceLists')}</Link> : null}</p>
  ) : null;
}

function NoGstNote({ note }: { note: string | null | undefined }) {
  const may = useMe().permissions.includes('gst:write');
  return note == null ? null : (
    <p className="kit-field-hint">{note} {t('estimate.withoutGst')} {may ? <Link href="/admin/gst-rates">{t('estimate.gstRates')}</Link> : null}</p>
  );
}

/** The same for the lines as typed, read a moment after the typing stops; nothing while a box isn't a number yet. */
function TypedGst({ id, lines }: { id: string; lines: { kind: Row['kind']; itemId: string; count: number; rate: string }[] }) {
  const now = JSON.stringify(lines);
  const [settled, setSettled] = useState(now);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(now), 300);
    return () => clearTimeout(timer);
  }, [now]);
  const valid = lines.length > 0 && putEstimate.input.shape.lines.safeParse(lines).success;
  const q = useApiQuery(getEstimate, { id, draft: valid ? lines : [] }, { enabled: valid && settled === now });
  // The last figures stay while the next are read, so the lines don't blink at each key.
  const [last, setLast] = useState<typeof q.data>();
  if (q.data !== undefined && q.data !== last) setLast(q.data);
  // A read that failed shows nothing rather than an old total under new lines.
  return valid && q.error === null && last !== undefined ? <><WithGst gst={last.gst} /><NoGstNote note={last.gstNote} /><NoListNote lines={last.lines} /></> : null;
}
// The server's own words name the fitted part that was changed.
const errorText = (e: unknown) => {
  const { code, message } = e as { code?: string; message?: string };
  return code === 'fitted_part_changed' ? message ?? '' : MESSAGES[code ?? ''] ?? t('service.err.unknown');
};

const answerSchema = z.object({ how: z.enum(['phone', 'in_person']), result: z.enum(['approved', 'declined']), reason: z.string().trim().max(500) })
  .refine((v) => v.result === 'approved' || v.reason !== '', { path: ['reason'], message: t('estimate.answer.reasonNeeded') });
const reasonSchema = z.object({ reason: markNotWorthRepairing.input.shape.reason });

/** The lines being priced: held here until saved, since each save sends them whole. */
function Editor({ id, version, saved, start, warranty, charges, error, setError }: {
  id: string; version: number | null; saved: boolean; start: Row[]; warranty: boolean; charges: { itemId: string; name: string }[];
  /** Held by the tab: a first save redraws this editor, and a refused send must still say why. */
  error: string | null; setError: (e: string | null) => void;
}) {
  const [rows, setRows] = useState<Row[]>(start);
  const [charge, setCharge] = useState('');
  const [asking, setAsking] = useState(false);
  const [bad, setBad] = useState<Record<string, string>>({});
  const save = useApiMutation(putEstimate, { invalidates: refresh });
  const send = useApiMutation(sendEstimate, { invalidates: refresh });
  // Read as every other amount box is: commas that group digits are taken out (RAD-278 D-093).
  const rateOf = (r: Row) => (warranty ? '0' : plainAmount(r.rate));
  const body = () => ({ id, lines: rows.map((l) => ({ kind: l.kind, itemId: l.itemId, count: l.count, rate: rateOf(l) })) });
  const work = useApiQuery(getJobWork, { id });
  const set = (n: number, change: Partial<Row>) => setRows(rows.map((r, i) => (i === n ? { ...r, ...change } : r)));
  const clearService = () => setBad((b) => { const rest = { ...b }; delete rest['service']; return rest; });
  const run = async (go: () => Promise<unknown>, done: string) => {
    if (save.isPending || send.isPending) return;
    setError(null);
    // The contract's own schema names the line and box that it refuses, before anything is sent.
    const found = putEstimate.input.safeParse(body());
    const refused: Record<string, string> = {};
    if (!found.success) {
      for (const i of found.error.issues) {
        const [, n, field] = i.path;
        if (typeof n === 'number' && (field === 'rate' || field === 'count')) refused[`${String(n)}.${field}`] = t(field === 'rate' ? 'estimate.err.rate' : 'estimate.err.count');
      }
    }
    setBad(refused);
    const first = Object.keys(refused)[0];
    if (first !== undefined) {
      const [n, field] = first.split('.');
      document.getElementById(`${field ?? ''}-${n ?? ''}`)?.focus();
      return;
    }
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
      <p className="kit-field-hint">{version === null ? t('estimate.draft.new') : t('estimate.draft.version', { n: String(saved ? version + 1 : version) })}</p>
      {warranty ? <p className="kit-field-hint">{t('estimate.warranty.note')}</p> : null}
      <InlineLines lines={rows.map((r) => ({ qty: String(r.count), rate: rateOf(r) }))} heads={[t('sales.line.item'), t('sales.line.qty'), t('sales.line.rate')]}>
      <ul className="record-list">
        {rows.map((r, n) => (
          <li key={n} className="record-line" data-cols="2">
            <span className="record-name">{r.name}</span>
            <div className="kit-field">
              <label htmlFor={`count-${String(n)}`}>{t('sales.line.qty')}</label>
              <input id={`count-${String(n)}`} aria-label={t('estimate.count', { name: r.name })} type="number" min={1} max={99} value={r.count === 0 ? '' : r.count} aria-invalid={bad[`${String(n)}.count`] !== undefined}
                aria-describedby={bad[`${String(n)}.count`] === undefined ? undefined : `count-${String(n)}-error`}
                onChange={(e) => set(n, { count: Math.max(0, Math.min(99, Math.trunc(Number(e.target.value)))) })} />
              {bad[`${String(n)}.count`] === undefined ? null : <p id={`count-${String(n)}-error`} className="kit-field-error">{bad[`${String(n)}.count`]}</p>}
            </div>
            <div className="kit-field">
              <label htmlFor={`rate-${String(n)}`}>{t('sales.line.rate')}</label>
              <input id={`rate-${String(n)}`} aria-label={t('estimate.rate', { name: r.name })} type="text" inputMode="decimal" value={warranty ? '0' : r.rate} readOnly={warranty} aria-invalid={bad[`${String(n)}.rate`] !== undefined}
                aria-describedby={bad[`${String(n)}.rate`] === undefined ? undefined : `rate-${String(n)}-error`}
                onChange={(e) => set(n, { rate: e.target.value })} />
              {bad[`${String(n)}.rate`] === undefined ? null : <p id={`rate-${String(n)}-error`} className="kit-field-error">{bad[`${String(n)}.rate`]}</p>}
              {r.noListRate === true && r.rate === '' ? <p className="kit-field-hint">{t('estimate.noListRate')}</p> : null}
            </div>
            <LineAmount line={{ qty: String(r.count), rate: rateOf(r) }} />
            <RemoveLine label={t('estimate.remove', { name: r.name })} onClick={() => { setBad({}); setRows(rows.filter((_, i) => i !== n)); }} />
          </li>
        ))}
      </ul>
      </InlineLines>
      <TypedGst id={id} lines={body().lines} />
      {/* A part picked since this was saved is offered here, its rate to be typed. */}
      {(work.data?.parts ?? []).filter((p) => !rows.some((r) => r.itemId === p.itemId)).map((p) => (
        <p key={p.itemId}>
          <button type="button" className="kit-button" onClick={() => {
            setRows([...rows, { kind: 'part', itemId: p.itemId, count: p.count, rate: warranty ? '0' : '', warranty, name: p.name }]);
            // The button leaves with the press: the keyboard goes to the new line's rate.
            setTimeout(() => document.getElementById(`rate-${String(rows.length)}`)?.focus(), 0);
          }}>
            {t('estimate.part.add', { name: p.name })}
          </button>
        </p>
      ))}
      <div className="kit-field">
        <label htmlFor="add-service">{t('estimate.service.add')}</label>
        <select id="add-service" value={charge} aria-invalid={bad['service'] !== undefined}
          aria-describedby={bad['service'] === undefined ? undefined : 'add-service-error'}
          onChange={(e) => { setCharge(e.target.value); clearService(); }}>
          <option value="" />
          {charges.map((c) => <option key={c.itemId} value={c.itemId}>{c.name}</option>)}
        </select>
      </div>
      <button type="button" className="kit-button"
        onClick={() => {
          const c = charges.find((x) => x.itemId === charge);
          // The button is never greyed: pressed with nothing chosen, it says what is missing.
          if (c === undefined) { setBad({ service: t('estimate.err.not_a_charge') }); document.getElementById('add-service')?.focus(); return; }
          setRows([...rows, { kind: 'service', itemId: c.itemId, count: 1, rate: '0', warranty, name: c.name }]); setCharge(''); clearService();
        }}>
        {t('estimate.service.addButton')}
      </button>
      {bad['service'] === undefined ? null : <p id="add-service-error" className="kit-field-error">{bad['service']}</p>}
      <div className="kit-actions">
        <button type="button" className="kit-button" aria-disabled={save.isPending} onClick={() => void run(() => save.submit(body()), t('estimate.saved'))}>{t('estimate.save')}</button>
        <button type="button" className="kit-button kit-button-primary" aria-disabled={send.isPending}
          onClick={() => {
            // Said here: a save first would remount this editor and lose the server's refusal.
            if (rows.length === 0) { setError(t('estimate.err.empty')); return; }
            if (!warranty && rows.every((r) => /^0*(\.0*)?$/.test(rateOf(r).trim()) && rateOf(r) !== '')) { setError(t('estimate.err.zero')); return; }
            void run(async () => { await save.submit(body()); await send.submit({ id }); }, t('estimate.sent'));
          }}>{t('estimate.send')}</button>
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

/** Asked only of a decline, where it is needed. */
function DeclineReason() {
  return useWatch({ name: 'result' }) === 'declined' ? <TextAreaField name="reason" label={t('estimate.answer.reason')} /> : null;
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
        <DeclineReason />
        <SubmitButton>{t('estimate.answer.submit')}</SubmitButton>
      </Form>
    </>
  );
}

export function EstimateTab({ id, status }: { id: string; status: string }) {
  const may = useMe().permissions.includes('estimates:write');
  const q = useApiQuery(getEstimate, { id });
  const [error, setError] = useState<string | null>(null);
  const data = q.data;
  // After a send, revise, answer or not-worth, the panel takes focus so the new state is read out, not lost with the button.
  const panel = useRef<HTMLDivElement>(null);
  const moved = useRef<string | null>(null);
  const now = data === undefined ? null : `${status}-${String(data.version ?? '')}`;
  useEffect(() => {
    // The first state shown is where the person arrived, not a move: only a change after it takes focus.
    if (now !== null && moved.current !== null && moved.current !== now) panel.current?.focus();
    if (now !== null) moved.current = now;
  }, [now]);
  if (data === undefined) {
    return q.error === null ? <p role="status">{t('loading')}</p>
      : <FailedNote error={q.error} retry={q.refetch} />;
  }
  const rows: Row[] = data.lines.map((l) => ({ kind: l.kind, itemId: l.itemId, count: l.count, rate: data.version === null && l.noListRate ? '' : asPrice(l.rate), warranty: l.warranty, name: l.name, noListRate: l.noListRate }));
  const editing = may && status === 'quote';
  return (
    <div ref={panel} tabIndex={-1}>
      {/* With nothing saved yet, a part picked since starts the editor afresh with it (W4). */}
      {editing ? <Editor key={`${String(data.version ?? JSON.stringify(rows.map((r) => [r.itemId, r.count])))}-${data.status ?? ''}`} id={id} version={data.version} saved={data.status !== 'draft'} start={rows} warranty={data.warranty} charges={data.charges} error={error} setError={setError} /> : (
        <>
          {data.lines.length === 0 ? <p>{t('estimate.none')}</p> : (
            <ul>{data.lines.map((l, n) => <li key={n}>{t('estimate.line', { name: l.name, n: String(l.count), amount: formatMoney(l.amount) })}{l.warranty ? ` ${t('estimate.warranty.tag')}` : ''}</li>)}</ul>
          )}
          {data.lines.length === 0 ? null : <><p>{t('estimate.total', { total: formatMoney(data.total) })}</p><WithGst gst={data.gst} /><NoGstNote note={data.gstNote} /><NoListNote lines={data.lines} /></>}
          {data.approvedStill === null ? null : <p><strong>{t(`estimate.${stillKey(data.approvedStill, status)}`, { total: formatMoney(data.approvedStill) })}</strong></p>}
          {data.status === null ? null : <p>{t(`estimate.status.${data.status}` as MessageKey, { n: String(data.version ?? '') })}</p>}
          {data.answer === null ? null : <p>{t(`estimate.answered.${data.answer.how}` as MessageKey)}{data.answer.reason === null ? '' : `: ${data.answer.reason}`}</p>}
          {may && status === 'approval' && data.version !== null ? <Answer id={id} version={data.version} /> : null}
        </>
      )}
    </div>
  );
}
