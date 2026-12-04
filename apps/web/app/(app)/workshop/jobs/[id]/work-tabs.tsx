'use client';
// The job card's work tabs (W4 RAD-183, jobs:work): the type's checklist, the parts picked from the catalog (those
// fitting the model first, "show all" one click away, never a price), and the diagnosis, submitted or can't be fixed.
// The job card (getJob) refreshes with every save, since a move changes its status.
import { formatMoment } from '@radcore/lib-common';
import { getJob } from '@radcore/lib-service/contract';
import {
  getJobWork, listJobParts, markCantFix, putJobChecks, putJobParts, submitDiagnosis,
} from '@radcore/lib-service/contract';
import Image from 'next/image';
import { useState } from 'react';
import { z } from 'zod';
import { Dialog } from '../../../../../components/ui/dialog/dialog.tsx';
import { FormActions } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { TextAreaField } from '../../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../../components/ui/form/form.tsx';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';

const refresh = [getJob, getJobWork, listJobParts] as const;
/** The refusals in the screen's words. */
const MESSAGES: Partial<Record<string, string>> = {
  wrong_status: t('service.err.wrong_status'), not_a_part: t('service.err.not_a_part'), unknown_product_type: t('service.err.unknown_product_type'),
};
type Tab = { id: string; status: string };
/** The tabs write only while the job is in diagnosis, for someone who may work it. */
const useEditable = (status: string) => useMe().permissions.includes('jobs:work') && status === 'diagnosis';

export function ChecklistTab({ id, status }: Tab) {
  const editable = useEditable(status);
  const work = useApiQuery(getJobWork, { id });
  const save = useApiMutation(putJobChecks, { invalidates: refresh });
  const [ticks, setTicks] = useState<Record<number, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const data = work.data;
  if (data === undefined) return <p>{t('loading')}</p>;
  const run = async (productTypeId: string, checks: { position: number; ok: boolean }[]) => {
    setError(null);
    try {
      await save.submit({ id, productTypeId, checks });
      setTicks({});
      later(t('service.saved'));
    } catch (e) {
      setError(MESSAGES[(e as { code?: string }).code ?? ''] ?? t('service.err.unknown'));
    }
  };
  const typeId = data.productTypeId ?? '';
  return (
    <>
      {error === null ? null : <div role="alert" className="kit-form-alert">{error}</div>}
      <label>{t('service.type')}{' '}
        <select value={typeId} disabled={!editable} onChange={(e) => void run(e.target.value, [])}>
          {data.types.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
      </label>
      <p className="kit-field-hint">{t('service.type.hint')}</p>
      {data.checklist.length === 0 ? <p>{t('service.checklist.empty')}</p> : (
        <ul className="kit-list">
          {data.checklist.map((l) => {
            const now = ticks[l.position] ?? l.ok;
            return (
              <li key={l.position}>
                <fieldset disabled={!editable}>
                  <legend>{l.text}</legend>
                  <label><input type="radio" name={`check-${l.position}`} checked={now === true}
                    onChange={() => setTicks({ ...ticks, [l.position]: true })} /> {t('service.ok')}</label>{' '}
                  <label><input type="radio" name={`check-${l.position}`} checked={now === false}
                    onChange={() => setTicks({ ...ticks, [l.position]: false })} /> {t('service.notOk')}</label>
                </fieldset>
              </li>
            );
          })}
        </ul>
      )}
      {editable ? (
        <button type="button" className="kit-button kit-button-primary" disabled={Object.keys(ticks).length === 0 || save.isPending}
          onClick={() => void run(typeId, Object.entries(ticks).map(([position, ok]) => ({ position: Number(position), ok })))}>
          {t('service.checklist.save')}
        </button>
      ) : null}
    </>
  );
}

export function PartsTab({ id, status }: Tab) {
  const editable = useEditable(status);
  const work = useApiQuery(getJobWork, { id });
  const picker = useApiQuery(listJobParts, { id }, { enabled: editable });
  const save = useApiMutation(putJobParts, { invalidates: refresh });
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const data = work.data;
  if (data === undefined) return <p>{t('loading')}</p>;
  const picked = new Map(data.parts.map((p) => [p.itemId, p.quantity]));
  const write = async (next: Map<string, number>) => {
    setError(null);
    try {
      await save.submit({ id, parts: [...next].map(([itemId, quantity]) => ({ itemId, quantity })) });
      later(t('service.saved'));
    } catch (e) {
      setError(MESSAGES[(e as { code?: string }).code ?? ''] ?? t('service.err.unknown'));
    }
  };
  const offered = (picker.data?.parts ?? []).filter((p) => all || p.fits || picked.has(p.itemId));
  return (
    <>
      {error === null ? null : <div role="alert" className="kit-form-alert">{error}</div>}
      <h2>{t('service.parts.picked')}</h2>
      {data.parts.length === 0 ? <p>{t('service.parts.none')}</p> : (
        <ul>{data.parts.map((p) => <li key={p.itemId}>{t('service.parts.line', { name: p.name, sku: p.sku, n: String(p.quantity) })}</li>)}</ul>
      )}
      {!editable ? null : (
        <>
          <h2>{t('service.parts.catalog')}</h2>
          <button type="button" className="kit-button" aria-pressed={all} onClick={() => setAll(!all)}>{t('service.parts.showAll')}</button>
          {offered.length === 0 ? <p>{t('service.parts.empty')}</p> : (
            <ul className="kit-list">
              {offered.map((p) => (
                <li key={p.itemId}>
                  {p.pictureUrl === null ? null : <Image src={p.pictureUrl} alt="" width={48} height={48} unoptimized />}
                  {t('service.parts.catalogLine', { name: p.name, sku: p.sku })}{p.fits ? '' : ` ${t('service.parts.noFit')}`}{' '}
                  <label>{t('service.parts.qty', { name: p.name })}{' '}
                    <input type="number" min={0} max={99} inputMode="numeric" value={picked.get(p.itemId) ?? 0} disabled={save.isPending}
                      onChange={(e) => {
                        const n = Math.max(0, Math.min(99, Math.trunc(Number(e.target.value))));
                        const next = new Map(picked);
                        if (n === 0) next.delete(p.itemId); else next.set(p.itemId, n);
                        void write(next);
                      }} />
                  </label>
                </li>
              ))}
            </ul>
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
  if (data === undefined) return <p>{t('loading')}</p>;
  return (
    <>
      {data.outcome === 'not_repaired' ? <p className="admin-notice">{t('service.cantFix.done')}</p> : null}
      {data.diagnosis === null ? null : (
        <>
          <p>{t('service.diagnosis.at', { at: formatMoment(data.diagnosis.at) })}</p>
          <p className="crm-message">{data.diagnosis.note}</p>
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
