'use client';
// An employee's email address (RAD-238, employees:write): payroll uses it for one thing, to email the person their payslip link
// when a month is paid. A blank leaves the saved address; a ticked Remove clears it.
import { getEmployee, updateEmployee } from '@radcore/lib-hr/contract';
import { z } from 'zod';
import { CheckboxField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../../components/ui/form/form.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { HR_MESSAGES } from '../../shared.ts';

const schema = z.object({ email: z.string().trim().email(t('hr.email.err')).or(z.literal('')), clear: z.boolean() });

export function EmailAddress({ id }: { id: string }) {
  const save = useApiMutation(updateEmployee, { invalidates: [getEmployee] });
  return (
    <section aria-labelledby="email-title">
      <h2 id="email-title">{t('hr.email.title')}</h2>
      <p>{t('hr.email.intro')}</p>
      <Form schema={schema} defaultValues={{ email: '', clear: false }} saved={false} messages={HR_MESSAGES}
        onSubmit={async (v) => {
          if (!v.clear && v.email === '') return void later(t('hr.email.nothing'));
          await save.submit({ id, email: v.clear ? null : v.email });
          later(t('hr.email.saved'));
        }}>
        <TextField name="email" label={t('hr.email.label')} type="email" autoComplete="off" hint={t('hr.stat.blank')} />
        <CheckboxField name="clear" label={t('hr.stat.clear', { what: t('hr.email.label') })} />
        <SubmitButton>{t('hr.stat.save')}</SubmitButton>
      </Form>
    </section>
  );
}
