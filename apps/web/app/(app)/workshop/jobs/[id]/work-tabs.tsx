'use client';
// The job card's work tabs (W4 RAD-183, jobs:work): the type's checklist, the parts picked from the catalog (those
// fitting the model first, "show all" one click away, never a price), and the diagnosis, submitted or can't be fixed.
// The job card (getJob) refreshes with every save, since a move changes its status.
import { FailedNote } from '../../../../../components/ui/page-state.tsx';
import { formatMoment } from '@radcore/lib-common';
import { getJob } from '@radcore/lib-service/contract';
import {
  getEstimate, getJobWork, listJobParts, markCantFix, putJobChecks, putJobParts, putJobType, submitDiagnosis,
} from '@radcore/lib-service/contract';
import Image from 'next/image';
import { useState } from 'react';
import { z } from 'zod';
import { Dialog } from '../../../../../components/ui/dialog/dialog.tsx';
import { FormActions } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { SelectField, TextAreaField } from '../../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../../components/ui/form/form.tsx';
import { useLeaveGuard } from '../../../../../components/ui/form/leave-guard.ts';
import { asQuantity } from '../../../admin/decimal.ts';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';

const refresh = [getJob, getJobWork, listJobParts] as const;
/** The refusals in the screen's words. */
const MESSAGES: Partial<Record<string, string>> = {
  wrong_status: t('service.err.wrong_status'), not_a_part: t('service.err.not_a_part'), unknown_product_type: t('service.err.unknown_product_type'),
  type_fixed: t('service.err.type_fixed'),
};
type Tab = { id: string; status: string };
/** The tabs write only while the job is in diagnosis, for someone who may work it. */
const useEditable = (status: string, statuses: readonly string[] = ['diagnosis']) => useMe().permissions.includes('jobs:work') && statuses.includes(status);
/** What shows while a query has no data: its failure (as the job card words it), or a status line. */
function waiting(q: { error: unknown; refetch: () => unknown }) {
  return q.error === null || q.error === undefined ? <p role="status">{t('loading')}</p>
    : <FailedNote error={q.error} retry={q.refetch} />;
}

const typeSchema = z.object({ productTypeId: putJobType.input.shape.productTypeId, reason: putJobType.input.shape.reason });

/** The type change, for whoever holds jobs:assign: confirmed with a reason, since it drops the parts picked. */
function TypeChange({ id, current, types, parts }: { id: string; current: string | null; types: { id: string; name: string }[]; parts: number }) {
  const [open, setOpen] = useState(false);
  const change = useApiMutation(putJobType, { invalidates: refresh });
  return (
    <>
      <button type="button" className="kit-button" onClick={() => setOpen(true)}>{t('service.type.change')}</button>
      <Dialog open={open} onOpenChange={setOpen} title={t('service.type.change')} description={t('service.type.hint')}>
        <Form schema={typeSchema} saved={false} messages={MESSAGES} defaultValues={{ productTypeId: current ?? '', reason: '' }}
          onSubmit={async (v) => {
            await change.submit({ id, ...v });
            setOpen(false);
            later(t('service.saved'));
          }}>
          <SelectField name="productTypeId" label={t('service.type')} placeholder={t('service.type.choose')}
            options={types.map((x) => ({ value: x.id, label: x.name }))} />
          <TextAreaField name="reason" label={t('service.type.reason')} hint={parts === 0 ? undefined : t('service.type.drops')} />
          <FormActions cancel={t('workshop.cancel')} submit={t('service.type.change')} />
        </Form>
      </Dialog>
    </>
  );
}

export function ChecklistTab({ id, status }: Tab) {
  const editable = useEditable(status);
  const assign = useMe().permissions.includes('jobs:assign') && status === 'diagnosis';
  const work = useApiQuery(getJobWork, { id });
  const save = useApiMutation(putJobChecks, { invalidates: refresh });
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const data = work.data;
  if (data === undefined) return waiting(work);
  const run = async (checks: { text: string; ok: boolean }[]) => {
    setError(null);
    try {
      await save.submit({ id, checks });
      setTicks({});
      later(t('service.saved'));
    } catch (e) {
      setError(MESSAGES[(e as { code?: string }).code ?? ''] ?? t('service.err.unknown'));
    }
  };
  return (
    <>
      {error === null ? null : <div role="alert" className="kit-form-alert">{error}</div>}
      <p>{t('service.type')}: {data.types.find((x) => x.id === data.productTypeId)?.name ?? ''}</p>
      {assign && !data.typeFixed ? <TypeChange id={id} current={data.productTypeId} types={data.types} parts={data.parts.length} /> : null}
      {data.checklist.length === 0 ? <p>{t('service.checklist.empty')}</p> : (
        <ul className="kit-list">
          {data.checklist.map((l) => {
            const now = ticks[l.text] ?? l.ok;
            return (
              <li key={l.text}>
                {/* The name and its answers on one row, on a phone too. */}
                <div role="group" aria-label={l.text} className="kit-actions">
                  <span>{l.text}{l.listed ? '' : ` ${t('service.checklist.removed')}`}</span>
                  <label><input type="radio" name={`check-${l.text}`} checked={now === true} disabled={!editable || !l.listed}
                    onChange={() => setTicks({ ...ticks, [l.text]: true })} /> {t('service.ok')}</label>
                  <label><input type="radio" name={`check-${l.text}`} checked={now === false} disabled={!editable || !l.listed}
                    onChange={() => setTicks({ ...ticks, [l.text]: false })} /> {t('service.notOk')}</label>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {editable && data.checklist.length > 0 ? (
        <button type="button" className="kit-button kit-button-primary" aria-disabled={save.isPending}
          onClick={() => {
            if (save.isPending) return;
            if (Object.keys(ticks).length === 0) setError(t('service.checklist.none'));
            else void run(Object.entries(ticks).map(([text, ok]) => ({ text, ok })));
          }}>
          {t('service.checklist.save')}
        </button>
      ) : null}
    </>
  );
}

/** What is typed in the count boxes, until Save (or Enter). Held by the page, since a tab is dropped when another opens,
 * and leaving the page with unsaved counts asks first. */
export function useTypedCounts(status: string) {
  const [draft, setDraft] = useState<Record<string, string>>({});
  const guard = useLeaveGuard(useEditable(status, ['diagnosis', 'quote']) && Object.keys(draft).length > 0, () => draft, true);
  return { draft, type: (itemId: string, typed: string) => { guard.acted(); setDraft((d) => ({ ...d, [itemId]: typed })); }, setDraft };
}

export function PartsTab({ id, status, counts: { draft, type, setDraft } }: Tab & { counts: ReturnType<typeof useTypedCounts> }) {
  const editable = useEditable(status, ['diagnosis', 'quote']);
  const work = useApiQuery(getJobWork, { id });
  const picker = useApiQuery(listJobParts, { id }, { enabled: editable });
  // The estimate proposes the picked parts, so it is read again (W4).
  const save = useApiMutation(putJobParts, { invalidates: [...refresh, getEstimate] });
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const data = work.data;
  if (data === undefined) return waiting(work);
  const picked = new Map(data.parts.map((p) => [p.itemId, p.count]));
  // Every save sends the whole list: what is picked, with the typed counts over it.
  const write = async () => {
    if (save.isPending) return;
    if (Object.keys(draft).length === 0) { setError(t('service.parts.noneTyped')); return; }
    const sent = draft;
    const next = new Map(picked);
    for (const [itemId, typed] of Object.entries(sent)) {
      const n = Math.max(0, Math.min(99, Math.trunc(Number(typed))));
      if (n === 0) next.delete(itemId); else next.set(itemId, n);
    }
    setError(null);
    try {
      await save.submit({ id, parts: [...next].map(([itemId, count]) => ({ itemId, count })) });
      setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k, v]) => sent[k] !== v)));
      later(t('service.saved'));
    } catch (e) {
      setError(MESSAGES[(e as { code?: string }).code ?? ''] ?? t('service.err.unknown'));
    }
  };
  const offered = (picker.data?.parts ?? []).filter((p) => all || p.fits || picked.has(p.itemId) || p.itemId in draft);
  return (
    <>
      {error === null ? null : <div role="alert" className="kit-form-alert">{error}</div>}
      <h2>{t('service.parts.picked')}</h2>
      {data.parts.length === 0 ? <p>{t('service.parts.none')}</p> : (
        <ul>{data.parts.map((p) => <li key={p.itemId}>{t('service.parts.line', { name: p.name, sku: p.sku, n: String(p.count) })}</li>)}</ul>
      )}
      {!editable ? null : (
        <>
          <h2>{t('service.parts.catalog')}</h2>
          <button type="button" className="kit-button" aria-pressed={all} onClick={() => setAll(!all)}>{t('service.parts.showAll')}</button>
          {offered.length === 0 ? <p>{t('service.parts.empty')}</p> : (
            <form noValidate onSubmit={(e) => { e.preventDefault(); void write(); }}>
              <ul className="kit-list">
                {offered.map((p) => (
                  <li key={p.itemId}>
                    {p.pictureUrl === null ? null : <Image src={p.pictureUrl} alt="" width={48} height={48} unoptimized />}
                    {t('service.parts.catalogLine', { name: p.name, sku: p.sku })}{p.fits ? '' : ` ${t('service.parts.noFit')}`}{p.stock === null ? '' : ` · ${t('service.parts.stock', { n: asQuantity(p.stock) })}`}{' '}
                    <label>{t('sales.line.qty')}{' '}
                      <input type="number" min={0} max={99} inputMode="numeric" aria-label={t('service.parts.qty', { name: p.name })}
                        value={draft[p.itemId] ?? String(picked.get(p.itemId) ?? 0)}
                        onChange={(e) => { setError(null); type(p.itemId, e.target.value); }} />
                    </label>
                  </li>
                ))}
              </ul>
              <button type="submit" className="kit-button kit-button-primary" aria-disabled={save.isPending}>{t('service.parts.save')}</button>
              {Object.keys(draft).length === 0 ? null : <span className="kit-field-hint">{' '}{t('service.parts.unsaved')}</span>}
            </form>
          )}
        </>
      )}
    </>
  );
}

const noteSchema = z.object({ note: submitDiagnosis.input.shape.note });
const reasonSchema = z.object({ reason: markCantFix.input.shape.reason });

export function DiagnosisTab({ id, status }: Tab) {
  const editable = useEditable(status);
  const work = useApiQuery(getJobWork, { id });
  const submit = useApiMutation(submitDiagnosis, { invalidates: refresh });
  const cant = useApiMutation(markCantFix, { invalidates: refresh });
  const [asking, setAsking] = useState(false);
  const data = work.data;
  if (data === undefined) return waiting(work);
  return (
    <>
      {data.outcome === 'not_repaired' ? <p className="admin-notice">{t('service.cantFix.done')}</p> : null}
      {data.diagnosis === null ? null : (
        <>
          <p>{t('service.diagnosis.at', { at: formatMoment(data.diagnosis.at) })}</p>
          <p>{data.diagnosis.note}</p>
        </>
      )}
      {!editable ? null : (
        <>
          <Form schema={noteSchema} saved={false} messages={MESSAGES} defaultValues={{ note: '' }}
            onSubmit={async (v) => {
              await submit.submit({ id, ...v });
              later(t('service.diagnosis.done'));
            }}>
            <TextAreaField name="note" label={t('service.diagnosis.note')} hint={t('service.diagnosis.hint')} />
            <SubmitButton>{t('service.diagnosis.submit')}</SubmitButton>
          </Form>
          <button type="button" className="kit-button" onClick={() => setAsking(true)}>{t('service.cantFix')}</button>
          <Dialog open={asking} onOpenChange={setAsking} title={t('service.cantFix')} description={t('service.cantFix.body')}>
            <Form schema={reasonSchema} saved={false} messages={MESSAGES} defaultValues={{ reason: '' }}
              onSubmit={async (v) => {
                await cant.submit({ id, ...v });
                setAsking(false);
                later(t('service.cantFix.done'));
              }}>
              <TextAreaField name="reason" label={t('service.cantFix.reason')} />
              <FormActions cancel={t('workshop.cancel')} submit={t('service.cantFix.submit')} />
            </Form>
          </Dialog>
        </>
      )}
    </>
  );
}
