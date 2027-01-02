'use client';
// An employee's profile (RAD-212, employees:read): phone and email masked without pii:read. Whoever holds users:write may
// give them a sign-in through the user invite, once.
import { Missing } from '../../../../../components/ui/record/record.tsx';
import { HomeLink, PageState } from '../../../../../components/ui/page-state.tsx';
import { formatDate, stateName } from '@radcore/lib-common';
import { getEmployee, giveSignIn } from '@radcore/lib-hr/contract';
import { listRoles } from '@radcore/lib-platform/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Fragment, useState, type ReactNode } from 'react';
import { z } from 'zod';
import { useCrumb } from '../../../../../components/shell/crumb.ts';
import { useMe } from '../../../../../components/shell/session-provider.tsx';
import { SelectField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../../components/ui/form/form.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { Pii } from '../../../../../components/ui/masked.tsx';
import { PageHead } from '../../../../../components/ui/page/page-head.tsx';
import { useApiMutation, useApiQuery } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { HR_MESSAGES } from '../../shared.ts';
import { EmployeeForm } from '../employee-form.tsx';
import { Leaving } from './leaving.tsx';
import { PaySection } from './pay.tsx';
import { TimeOffSection } from './time-off.tsx';

const signInSchema = z.object({ email: giveSignIn.input.shape.email, role: z.string().min(1, t('hr.signIn.role.pick')) });

function SignIn({ id }: { id: string }) {
  const roles = useApiQuery(listRoles, {}).data?.roles ?? [];
  const give = useApiMutation(giveSignIn, { invalidates: [getEmployee] });
  return (
    <section className="kit-card" aria-labelledby="sign-in-title">
      <h2 className="kit-card-title" id="sign-in-title">{t('hr.signIn.title')}</h2>
      <p>{t('hr.signIn.intro')}</p>
      <Form schema={signInSchema} defaultValues={{ email: '', role: '' }} saved={false} messages={HR_MESSAGES} onSubmit={async (v) => {
        await give.submit({ id, ...v });
        later(t('hr.signIn.sent'));
      }}>
        <TextField name="email" label={t('hr.signIn.email')} type="email" autoComplete="off" />
        <SelectField name="role" label={t('hr.signIn.role')} placeholder={t('hr.signIn.role.pick')} options={roles.map((r) => ({ value: r.key, label: r.name }))} />
        <SubmitButton>{t('hr.signIn.send')}</SubmitButton>
      </Form>
    </section>
  );
}

export default function EmployeePage() {
  const { id } = useParams<{ id: string }>();
  const { permissions } = useMe();
  const q = useApiQuery(getEmployee, { id }, { enabled: permissions.includes('employees:read') });
  const e = q.data;
  useCrumb(e?.name);
  const [editing, setEditing] = useState(false);
  const [leaving, setLeaving] = useState(false);
  if (!permissions.includes('employees:read')) return <PageState title={t('state.noAccess')} action={<HomeLink />}><p>{t('hr.cannot')}</p></PageState>;
  if (e === undefined && q.error !== null) {
    return <Missing back={<Link href="/hr/employees">{t('hr.employees.title')}</Link>} text={t('hr.profile.notFound')} error={q.error} retry={q.refetch} />;
  }
  if (e === undefined) return <p role="status">{t('loading')}</p>;
  const date = (d: string | null) => (d === null ? null : formatDate(d));
  const masked = (v: typeof e.pan) => (v === null ? null : <Pii value={v} />);
  // A fact that isn't filled in takes no line.
  const cards: [string, string, [string, ReactNode][]][] = [
    ['work', t('hr.profile.work'), [
      [t('hr.col.designation'), e.designation],
      [t('hr.profile.department'), e.department],
      [t('hr.profile.joined'), date(e.joinedOn)],
      [t('hr.profile.manager'), e.manager === null ? null : <Link href={`/hr/employees/${e.manager.id}`}>{e.manager.name}</Link>],
      [t('hr.profile.status'), t(e.active ? 'hr.profile.active' : 'hr.profile.inactive')],
      [t('hr.exit.title'), e.exit === null ? null : `${t(`hr.exit.${e.exit.kind}`)}, ${formatDate(e.exit.lastDay)}`],
      [t('hr.profile.signIn'), t(e.signIn ? 'hr.profile.signIn.yes' : 'hr.profile.signIn.no')],
    ]],
    ['contact', t('hr.profile.contact'), [[t('hr.col.phone'), masked(e.phone)], [t('hr.col.email'), masked(e.email)]]],
    ['payroll', t('hr.profile.payroll'), [
      [t('hr.profile.state'), e.workState === null ? null : stateName(e.workState) ?? e.workState],
      [t('hr.profile.pan'), masked(e.pan)], [t('hr.profile.uan'), masked(e.uan)], [t('hr.profile.esic'), masked(e.esicNumber)],
    ]],
  ];
  return (
    <>
      <PageHead title={`${e.name} (${e.code})`}
        more={e.exit === null && permissions.includes('employees:write') ? [{ label: t('hr.exit.save'), onSelect: () => setLeaving(true) }] : []}
        actions={permissions.includes('employees:write') ? <button type="button" className="kit-button" onClick={() => setEditing(true)}>{t('hr.employees.edit')}</button> : null} />
      {editing ? <EmployeeForm employee={e} onClose={() => setEditing(false)} /> : null}
      <div className="admin-fact-cards">
        {cards.map(([key, title, facts]) => {
          const filled = facts.filter(([, v]) => v !== null);
          return (
            <section key={key} className="kit-card" aria-labelledby={`${key}-title`}>
              <h2 id={`${key}-title`} className="kit-card-title">{title}</h2>
              {filled.length === 0 ? <p className="kit-hint">{t('hr.profile.empty')}</p> : (
                <dl className="admin-facts" aria-label={title}>
                  {filled.map(([label, v]) => <Fragment key={label}><dt>{label}</dt><dd>{v}</dd></Fragment>)}
                </dl>
              )}
              {key === 'payroll' ? <p><a href="#pay-title">{t('hr.pay.way')}</a></p> : null}
            </section>
          );
        })}
        {!e.signIn && permissions.includes('users:write') && permissions.includes('roles:read') ? <SignIn id={e.id} /> : null}
        <Leaving e={e} recording={leaving} close={() => setLeaving(false)} />
      </div>
      <TimeOffSection id={e.id} name={e.name} />
      <PaySection id={e.id} name={e.name} />
    </>
  );
}
