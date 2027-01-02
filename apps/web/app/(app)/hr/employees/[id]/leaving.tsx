'use client';
// Leaving the company (RAD-219, ADR-014 §10): employees:write records a resignation or termination with its last working day;
// the sign-in goes off the day after. pay:write then prepares the final settlement, which a second person approves in Pay approvals.
import { dec, formatDate, formatMoney, indiaDate } from '@radcore/lib-common';
import { getEmployee, recordExit, withdrawExit } from '@radcore/lib-hr/contract';
import { prepareFinal } from '@radcore/lib-payroll/contract';
import Link from 'next/link';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { SelectField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { useHeldLeads } from '../../../crm/held-leads.tsx';
import { ConfirmDialog } from '../../../admin/shared.tsx';
import { failure, HR_MESSAGES } from '../../shared.ts';

type Employee = z.output<typeof getEmployee.output>;
const schema = z.object({ kind: z.string().min(1, t('hr.exit.err.kind')), lastDay: recordExit.input.shape.lastDay, reason: z.string().trim().max(300) });

export function Leaving({ e, recording, close }: { e: Employee; recording: boolean; close: () => void }) {
  const may = useMe().permissions;
  const exit = useApiMutation(recordExit, { invalidates: [getEmployee] });
  const final = useApiMutation(prepareFinal, { invalidates: [] });
  const back = useApiMutation(withdrawExit, { invalidates: [getEmployee] });
  const [problem, setProblem] = useState('');
  const [made, setMade] = useState(false);
  const [pending, setPending] = useState<z.output<typeof schema> | null>(null);
  const [draft, setDraft] = useState({ kind: '', lastDay: '', reason: '' });
  const [asking, setAsking] = useState(false);
  const today = indiaDate(new Date());
  const held = useHeldLeads(pending === null ? null : e.userId);
  if (e.exit === null) {
    if (!may.includes('employees:write')) return null;
    return (
      <>
        <FormDialog open={recording} onOpenChange={(o) => { if (!o) close(); }} title={t('hr.exit.save')} description={t('hr.exit.intro')} schema={schema} defaultValues={draft}
          messages={HR_MESSAGES} cancel={t('admin.cancel')} action={t('hr.exit.save')} onSubmit={(v) => { setDraft(v); setPending(v); close(); return Promise.resolve(); }}>
          <SelectField name="kind" label={t('hr.exit.kind')} placeholder={t('hr.exit.kind.pick')}
            options={[{ value: 'resignation', label: t('hr.exit.resignation') }, { value: 'termination', label: t('hr.exit.termination') }]} />
          <TextField name="lastDay" label={t('hr.exit.lastDay')} type="date" />
          <TextField name="reason" label={t('hr.exit.reason')} autoComplete="off" />
        </FormDialog>
        <ConfirmDialog open={pending !== null} onOpenChange={(o) => { if (!o) setPending(null); }} messages={HR_MESSAGES}
          title={t('hr.exit.confirm.title', { name: e.name })}
          body={t(pending !== null && pending.lastDay < today ? 'hr.exit.confirm.now' : 'hr.exit.confirm.body', { name: e.name, kind: t(`hr.exit.${pending?.kind === 'termination' ? 'termination' : 'resignation'}`), day: pending === null ? '' : formatDate(pending.lastDay) })}
          action={t('hr.exit.confirm.action')} done={t('hr.exit.saved')}
          onConfirm={async () => {
            if (pending === null) return;
            await held.handOn();
            await exit.submit({ id: e.id, kind: pending.kind as 'resignation', lastDay: pending.lastDay, ...(pending.reason === '' ? {} : { reason: pending.reason }) });
          }}>
          {held.block}
        </ConfirmDialog>
      </>
    );
  }
  return (
    <section className="kit-card" aria-labelledby="exit-title">
      <h2 className="kit-card-title" id="exit-title">{t('hr.exit.title')}</h2>
      <p>{t('hr.exit.recorded', { kind: t(`hr.exit.${e.exit.kind}`), day: formatDate(e.exit.lastDay) })}{e.exit.reason === null ? '' : ` ${e.exit.reason}`}</p>
      {may.includes('pay:write') && !e.active ? (
        <p>
          <button type="button" className="kit-button" aria-disabled={final.isPending} onClick={() => {
            if (final.isPending) return;
            setProblem('');
            void final.submit({ employeeId: e.id }).then((r) => {
              setMade(true);
              setProblem([dec(r.advanceLeft).gt('0') ? t('hr.exit.advanceLeft', { n: formatMoney(r.advanceLeft) }) : '',
                dec(r.overpaidDays).gt('0') ? t('hr.exit.overpaid', { days: r.overpaidDays }) : ''].filter(Boolean).join(' '));
            }, (x: unknown) => setProblem(failure(x)));
          }}>{t('hr.exit.final')}</button>{' '}
          {made ? <Link className="kit-button" href="/hr/payroll">{t('hr.exit.finalMade')}</Link> : null}
        </p>
      ) : null}
      {may.includes('pay:write') && !e.active ? <p>{t('hr.exit.gratuity')}</p> : null}
      {e.active && may.includes('employees:write') ? (
        <p><button type="button" className="kit-button" onClick={() => setAsking(true)}>{t('hr.exit.withdraw')}</button></p>
      ) : null}
      <ConfirmDialog open={asking} onOpenChange={setAsking} messages={HR_MESSAGES} title={t('hr.exit.withdraw.title', { name: e.name })}
        body={t('hr.exit.withdraw.body')} action={t('hr.exit.withdraw')} keep done={t('hr.exit.withdrawn')}
        onConfirm={async () => { await back.submit({ id: e.id }); }} />
      {problem === '' ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
    </section>
  );
}
