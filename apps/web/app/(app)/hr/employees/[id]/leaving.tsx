'use client';
// Leaving the company (RAD-219, ADR-014 §10): employees:write records a resignation or termination with its last working day;
// the sign-in goes off the day after. pay:write then prepares the final settlement, which a second person approves in Pay approvals.
import { dec, formatDate, formatMoney } from '@radcore/lib-common';
import { getEmployee, recordExit, withdrawExit } from '@radcore/lib-hr/contract';
import { prepareFinal } from '@radcore/lib-payroll/contract';
import Link from 'next/link';
import { useState } from 'react';
import { z } from 'zod';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { SelectField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../../components/ui/form/form.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { ConfirmDialog } from '../../../admin/shared.tsx';
import { failure, HR_MESSAGES } from '../../shared.ts';

type Employee = z.output<typeof getEmployee.output>;
const schema = z.object({ kind: z.string().min(1, t('hr.exit.err.kind')), lastDay: recordExit.input.shape.lastDay, reason: z.string().trim().max(300) });

export function Leaving({ e }: { e: Employee }) {
  const may = useMe().permissions;
  const exit = useApiMutation(recordExit, { invalidates: [getEmployee] });
  const final = useApiMutation(prepareFinal, { invalidates: [] });
  const back = useApiMutation(withdrawExit, { invalidates: [getEmployee] });
  const [problem, setProblem] = useState('');
  const [made, setMade] = useState(false);
  const [pending, setPending] = useState<z.output<typeof schema> | null>(null);
  if (e.exit === null) {
    if (!may.includes('employees:write')) return null;
    return (
      <section aria-labelledby="exit-title">
        <h2 id="exit-title">{t('hr.exit.title')}</h2>
        <p>{t('hr.exit.intro')}</p>
        <Form schema={schema} defaultValues={{ kind: '', lastDay: '', reason: '' }} saved={false} messages={HR_MESSAGES} onSubmit={(v) => { setPending(v); return Promise.resolve(); }}>
          <SelectField name="kind" label={t('hr.exit.kind')} placeholder={t('hr.exit.kind.pick')}
            options={[{ value: 'resignation', label: t('hr.exit.resignation') }, { value: 'termination', label: t('hr.exit.termination') }]} />
          <TextField name="lastDay" label={t('hr.exit.lastDay')} type="date" />
          <TextField name="reason" label={t('hr.exit.reason')} autoComplete="off" />
          <SubmitButton>{t('hr.exit.save')}</SubmitButton>
        </Form>
        <ConfirmDialog open={pending !== null} onOpenChange={(o) => { if (!o) setPending(null); }} messages={HR_MESSAGES}
          title={t('hr.exit.confirm.title', { name: e.name })}
          body={t('hr.exit.confirm.body', { name: e.name, kind: t(`hr.exit.${pending?.kind === 'termination' ? 'termination' : 'resignation'}`), day: pending === null ? '' : formatDate(pending.lastDay) })}
          action={t('hr.exit.confirm.action')} done={t('hr.exit.saved')}
          onConfirm={async () => {
            if (pending === null) return;
            await exit.submit({ id: e.id, kind: pending.kind as 'resignation', lastDay: pending.lastDay, ...(pending.reason === '' ? {} : { reason: pending.reason }) });
          }} />
      </section>
    );
  }
  return (
    <section aria-labelledby="exit-title">
      <h2 id="exit-title">{t('hr.exit.title')}</h2>
      <p>{t('hr.exit.recorded', { kind: t(`hr.exit.${e.exit.kind}`), day: formatDate(e.exit.lastDay) })}{e.exit.reason === null ? '' : ` ${e.exit.reason}`}</p>
      {may.includes('pay:write') && !e.active ? (
        <p>
          <button type="button" className="kit-button" disabled={final.isPending} onClick={() => {
            setProblem('');
            void final.submit({ employeeId: e.id }).then((r) => {
              setMade(true);
              if (dec(r.advanceLeft).gt('0')) setProblem(t('hr.exit.advanceLeft', { n: formatMoney(r.advanceLeft) }));
            }, (x: unknown) => setProblem(failure(x)));
          }}>{t('hr.exit.final')}</button>{' '}
          {made ? <Link href="/hr/payroll">{t('hr.exit.finalMade')}</Link> : null}
        </p>
      ) : null}
      {e.active && may.includes('employees:write') ? (
        <p><button type="button" className="kit-button" disabled={back.isPending} onClick={() => {
          setProblem('');
          void back.submit({ id: e.id }).then(() => later(t('hr.exit.withdrawn')), (x: unknown) => setProblem(failure(x)));
        }}>{t('hr.exit.withdraw')}</button></p>
      ) : null}
      {problem === '' ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
    </section>
  );
}
