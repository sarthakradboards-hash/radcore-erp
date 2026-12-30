'use client';
// An employee's profile (RAD-212, employees:read): phone and email masked without pii:read. Whoever holds users:write may
// give them a sign-in through the user invite, once.
import { HomeLink, PageState } from '../../../../../components/ui/page-state.tsx';
import { formatDate, stateName } from '@radcore/lib-common';
import { getEmployee, giveSignIn } from '@radcore/lib-hr/contract';
import { listRoles } from '@radcore/lib-platform/contract';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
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
import { ApiError } from '../../../../../lib/api-client.ts';
import { failure, HR_MESSAGES } from '../../shared.ts';
import { EmployeeForm } from '../employee-form.tsx';
import { EmailAddress } from './email-address.tsx';
import { Leaving } from './leaving.tsx';
import { PaySection } from './pay.tsx';
import { StatutoryDetails } from './statutory-details.tsx';

const signInSchema = z.object({ email: giveSignIn.input.shape.email, role: z.string().min(1, t('hr.signIn.role.pick')) });

function SignIn({ id }: { id: string }) {
  const roles = useApiQuery(listRoles, {}).data?.roles ?? [];
  const give = useApiMutation(giveSignIn, { invalidates: [getEmployee] });
  return (
    <section aria-labelledby="sign-in-title">
      <h2 id="sign-in-title">{t('hr.signIn.title')}</h2>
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
  if (!permissions.includes('employees:read')) return <PageState title={t('state.noAccess')} action={<HomeLink />}><p>{t('hr.cannot')}</p></PageState>;
  if (q.error instanceof ApiError && q.error.code === 'not_found') return <p className="admin-notice">{t('hr.profile.notFound')}</p>;
  if (q.error !== null) return <p role="alert" className="admin-notice">{failure(q.error)}</p>;
  if (e === undefined) return <p role="status">{t('loading')}</p>;
  const none = t('hr.none');
  return (
    <>
      <PageHead title={`${e.name} (${e.code})`}
        actions={permissions.includes('employees:write') ? <button type="button" className="kit-button" onClick={() => setEditing(true)}>{t('hr.employees.edit')}</button> : null} />
      {editing ? <EmployeeForm employee={e} onClose={() => setEditing(false)} /> : null}
      <dl className="admin-facts" aria-label={t('hr.profile.facts')}>
        <dt>{t('hr.col.designation')}</dt><dd>{e.designation ?? none}</dd>
        <dt>{t('hr.profile.department')}</dt><dd>{e.department ?? none}</dd>
        <dt>{t('hr.profile.joined')}</dt><dd>{e.joinedOn === null ? none : formatDate(e.joinedOn)}</dd>
        <dt>{t('hr.profile.manager')}</dt><dd>{e.manager === null ? none : <Link href={`/hr/employees/${e.manager.id}`}>{e.manager.name}</Link>}</dd>
        <dt>{t('hr.profile.state')}</dt><dd>{e.workState === null ? none : stateName(e.workState) ?? e.workState}</dd>
        <dt>{t('hr.col.phone')}</dt><dd><Pii value={e.phone ?? none} /></dd>
        <dt>{t('hr.col.email')}</dt><dd><Pii value={e.email ?? none} /></dd>
        <dt>{t('hr.profile.pan')}</dt><dd><Pii value={e.pan ?? none} /></dd>
        <dt>{t('hr.profile.uan')}</dt><dd><Pii value={e.uan ?? none} /></dd>
        <dt>{t('hr.profile.esic')}</dt><dd><Pii value={e.esicNumber ?? none} /></dd>
        <dt>{t('hr.profile.status')}</dt><dd>{t(e.active ? 'hr.profile.active' : 'hr.profile.inactive')}</dd>
        {e.exit === null ? null : <><dt>{t('hr.exit.title')}</dt><dd>{t(`hr.exit.${e.exit.kind}`)}, {formatDate(e.exit.lastDay)}</dd></>}
        <dt>{t('hr.profile.signIn')}</dt><dd>{t(e.signIn ? 'hr.profile.signIn.yes' : 'hr.profile.signIn.no')}</dd>
      </dl>
      {!e.signIn && permissions.includes('users:write') && permissions.includes('roles:read') ? <SignIn id={e.id} /> : null}
      {permissions.includes('employees:write') ? <><EmailAddress id={e.id} /><StatutoryDetails e={e} /></> : null}
      <Leaving e={e} />
      <PaySection id={e.id} name={e.name} />
    </>
  );
}
