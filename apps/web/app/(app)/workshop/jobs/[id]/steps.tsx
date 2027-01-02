'use client';
// The steps around hand-back (RAD-187, ADR-011 §2): repair done, back to repair, hand back unrepaired, cancel and reopen.
// Each shows only in the status it applies to, for a person holding its key; the server holds every rule. A reason is asked
// where the move needs one. The bill and payment come in their own part.
import { cancelJob, changeEstimate, getEstimate, getJob, getJobSupply, getJobWork, handBackUnrepaired, markRepairDone, reopenJob, sendBackToRepair } from '@radcore/lib-service/contract';
import { useState, type ReactNode } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import type { MenuItem } from '../../../../../components/ui/dialog/menu.tsx';
import { Dialog } from '../../../../../components/ui/dialog/dialog.tsx';
import { FormActions } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { TextAreaField } from '../../../../../components/ui/form/fields.tsx';
import { Form } from '../../../../../components/ui/form/form.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ConfirmDialog } from '../../../admin/shared.tsx';

export const MESSAGES: Partial<Record<string, string>> = { wrong_status: t('service.err.wrong_status'), was_repaired: t('steps.err.was_repaired'), parts_fitted: t('steps.err.parts_fitted'),
  not_found: t('steps.err.not_found'),
  // What billing can still refuse after the page was read.
  walk_in_pays_in_full: t('steps.err.pay'), parts_not_fitted: t('steps.err.parts_not_fitted'), places_not_set: t('supply.err.places_not_set'), period_locked: t('sales.err.period_locked'),
  year_not_open: t('sales.err.year_not_open'), month_filed: t('sales.err.month_filed'), company_profile_incomplete: t('sales.err.company_profile_incomplete'),
  no_gst_rate: t('sales.err.no_gst_rate'), not_enough_stock: t('sales.err.not_enough_stock') };
const reasonSchema = z.object({ reason: cancelJob.input.shape.reason });
type Ask = 'back' | 'change' | 'cancel' | 'reopen' | 'return' | null;

/** The job's steps for this person, and where focus goes once one is done (the button pressed leaves with the status).
 * `actions` holds the step that comes next, with its notes and every step's dialog; `more` the rest, for the header's menu. */
export function useJobSteps({ id, status, hidden, toHeading }: { id: string; status: string; hidden: boolean; toHeading: () => void }): { actions: ReactNode; more: MenuItem[] } {
  const { permissions } = useMe();
  const has = (k: string) => permissions.includes(k);
  const refresh = { invalidates: [getJob, getJobWork] };
  const done = useApiMutation(markRepairDone, refresh);
  const back = useApiMutation(sendBackToRepair, refresh);
  const change = useApiMutation(changeEstimate, { invalidates: [...refresh.invalidates, getEstimate] });
  const give = useApiMutation(handBackUnrepaired, refresh);
  const cancel = useApiMutation(cancelJob, refresh);
  const reopen = useApiMutation(reopenJob, refresh);
  const [ask, setAsk] = useState<Ask>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Only a job at ready needs its outcome: a repaired one is handed back with its bill.
  const work = useApiQuery(getJobWork, { id }, { enabled: status === 'ready' && (has('jobs:hand_back') || has('jobs:work')) });
  // A part fitted to the job is billed at hand-back, which takes payment on its own screen: until it lands, this one only hands back a job with nothing fitted.
  const supply = useApiQuery(getJobSupply, { id }, { enabled: ['repair', 'ready'].includes(status) && (has('jobs:hand_back') || has('jobs:work')) });
  // Parts of the approved estimate not yet fitted: Repair done waits for them, and a job already at ready goes back to repair.
  const toFit = supply.data?.fit.filter((f) => !f.fitted).map((f) => f.name).join(', ') ?? '';
  // A job not repaired may keep an old approved estimate (cancelled and reopened): nothing of it is to be fitted.
  const stuck = status === 'ready' && work.data?.outcome === 'repaired' && toFit !== '';
  const fitted = supply.data?.fit.some((f) => f.fitted) === true;
  const shut = (said: string) => { setAsk(null); toHeading(); later(said); };
  const open = ['diagnosis', 'quote', 'approval', 'repair', 'parts', 'ready'].includes(status);
  const reasonDialog = (kind: 'back' | 'change' | 'cancel' | 'reopen', send: (v: { reason: string }) => Promise<unknown>) => (
    <Dialog open={ask === kind} onOpenChange={(o) => { if (!o) setAsk(null); }} title={t(`steps.${kind}`)} description={t(`steps.${kind}.body`)}>
      <Form schema={reasonSchema} saved={false} messages={MESSAGES} defaultValues={{ reason: '' }}
        onSubmit={async (v) => { await send(v); shut(t(`steps.${kind}.done`)); }}>
        <TextAreaField name="reason" label={t('steps.reason')} />
        {/* Beside "Cancel job", "Cancel" would read as the same thing. */}
        <FormActions cancel={t(kind === 'cancel' ? 'kit.reason.keep' : 'workshop.cancel')} keep={kind === 'cancel'} submit={t(`steps.${kind}.submit`)} />
      </Form>
    </Dialog>
  );
  // Repair done and handing back unrepaired are what comes next; the others turn a job round.
  const next = [
    status === 'repair' && has('jobs:work') ? { key: 'done', label: t('steps.done'), go: () => { if (done.isPending || toFit !== '') return; setProblem(null); done.submit({ id }).then(() => { toHeading(); later(t('steps.done.done')); },
      // The server's own words name what is short (a fitted part the estimate now wants more of).
      (e: { code?: string; message?: string }) => setProblem((e.code === 'parts_not_fitted' ? e.message : MESSAGES[e.code ?? '']) ?? t('service.err.unknown'))); } } : null,
    stuck && has('jobs:work') ? { key: 'back', label: t('steps.back'), go: () => setAsk('back') } : null,
    status === 'ready' && has('jobs:hand_back') && work.data?.outcome === 'not_repaired' && supply.data !== undefined && !fitted ? { key: 'return', label: t('steps.return'), go: () => setAsk('return') } : null,
  ].filter((b) => b !== null);
  const more = hidden ? [] : [
    status === 'ready' && !stuck && has('jobs:work') ? { label: t('steps.back'), onSelect: () => setAsk('back') } : null,
    (status === 'repair' || status === 'parts') && has('jobs:work') ? { label: t('steps.change'), onSelect: () => setAsk('change') } : null,
    open && has('jobs:cancel') ? { label: t('steps.cancel'), onSelect: () => setAsk('cancel') } : null,
    (status === 'returned' || status === 'cancelled') && has('jobs:cancel') ? { label: t('steps.reopen'), onSelect: () => setAsk('reopen') } : null,
  ].filter((b) => b !== null);
  const blocked = status === 'ready' && has('jobs:hand_back') && work.data?.outcome === 'not_repaired' && fitted;
  const actions = hidden ? null : (
    <>
      {next.map((b) => <button key={b.key} type="button" className="kit-button kit-button-primary" aria-disabled={b.key === 'done' && (done.isPending || toFit !== '')} onClick={b.go}>{b.label}</button>)}
      {blocked ? <p>{t('steps.return.fitted')}</p> : null}
      {!(stuck || (status === 'repair' && toFit !== '')) ? null : <p>{t(status === 'repair' ? 'steps.toFit' : 'steps.toFit.ready', { names: toFit })}</p>}
      {problem === null ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
      {work.error === null || work.error === undefined ? null : <p role="alert" className="kit-form-alert">{t('steps.err.work')}</p>}
      {reasonDialog('back', (v) => back.submit({ id, ...v }))}
      {reasonDialog('change', (v) => change.submit({ id, ...v }))}
      {reasonDialog('cancel', (v) => cancel.submit({ id, ...v }))}
      {reasonDialog('reopen', (v) => reopen.submit({ id, ...v }))}
      <ConfirmDialog open={ask === 'return'} onOpenChange={(o) => { if (!o) setAsk(null); }} messages={MESSAGES} title={t('steps.return')} body={t('steps.return.body')}
        action={t('steps.return.submit')} done={t('steps.return.done')} onConfirm={async () => { await give.submit({ id, payments: [] }); toHeading(); }} />
    </>
  );
  return { actions, more };
}
