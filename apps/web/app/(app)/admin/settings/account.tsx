'use client';
// The settings that name a money account (RAD-277): chosen from the switched-on ones and shown by name.
import { listMoneyAccounts } from '@radcore/lib-accounts/contract';
import { setSetting } from '@radcore/lib-platform/contract';
import { z } from 'zod';
import { FormActions } from '../../../../components/ui/dialog/form-dialog.tsx';
import { SelectField, TextAreaField } from '../../../../components/ui/form/fields.tsx';
import { Form } from '../../../../components/ui/form/form.tsx';
import { useApiQuery } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { MESSAGES } from '../shared.tsx';
import type { Setting } from './types.ts';

const schema = z.object({ account: z.string(), reason: setSetting.input.shape.reason });

export function AccountName({ id }: { id: string }) {
  const accounts = useApiQuery(listMoneyAccounts, {});
  if (accounts.isError) return t('admin.settings.account.hidden');
  if (accounts.data === undefined) return t('loading');
  return accounts.data.items.find((a) => a.id === id)?.name ?? t('admin.settings.account.off');
}

export function AccountForm({ setting, onSave }: { setting: Setting; onSave: (id: string | null, why: string) => Promise<unknown> }) {
  const accounts = useApiQuery(listMoneyAccounts, {});
  // The select takes its starting value once, so the form waits for its options.
  if (accounts.data === undefined) return <p role="status">{t(accounts.isError ? 'admin.settings.account.hidden' : 'loading')}</p>;
  const current = typeof setting.value === 'string' ? setting.value : '';
  const options = accounts.data.items.map((a) => ({ value: a.id, label: a.name }));
  // A switched-off account stays chosen until the person picks another; the server refuses to save it again.
  if (current !== '' && !options.some((o) => o.value === current)) options.push({ value: current, label: t('admin.settings.account.off') });
  return (
    <Form schema={schema} saved={false} messages={MESSAGES} defaultValues={{ account: current, reason: '' }}
      onSubmit={({ account, reason }) => onSave(account === '' ? null : account, reason)}>
      <SelectField name="account" label={setting.label} hint={setting.description} options={options} placeholder={t('admin.settings.account.unset')} />
      <TextAreaField name="reason" label={t('admin.reason')} />
      <FormActions cancel={t('admin.cancel')} submit={t('admin.settings.save')} />
    </Form>
  );
}
