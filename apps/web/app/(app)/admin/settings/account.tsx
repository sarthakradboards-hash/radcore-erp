'use client';
// The settings that name a money account (RAD-277): chosen from the switched-on ones and shown by name.
import { setSetting } from '@radcore/lib-platform/contract';
import { z } from 'zod';
import { FormActions } from '../../../../components/ui/dialog/form-dialog.tsx';
import { SelectField, TextAreaField } from '../../../../components/ui/form/fields.tsx';
import { Form } from '../../../../components/ui/form/form.tsx';
import { FailedNote } from '../../../../components/ui/page-state.tsx';
import { t } from '../../../../lib/i18n/index.ts';
import { useMoneyAccounts, useMoneyAccountsFault } from '../../sales/money-accounts.ts';
import { MESSAGES } from '../shared.tsx';
import type { Setting } from './types.ts';

const schema = z.object({ account: z.string(), reason: setSetting.input.shape.reason });

export function AccountName({ id }: { id: string }) {
  const accounts = useMoneyAccounts();
  const fault = useMoneyAccountsFault();
  if (fault !== null) return <FailedNote {...fault} />;
  if (accounts === 'hidden') return t('admin.settings.account.hidden');
  if (accounts === null) return t('loading');
  return accounts.find((a) => a.value === id)?.label ?? t('admin.settings.account.off');
}

export function AccountForm({ setting, onSave }: { setting: Setting; onSave: (id: string | null, why: string) => Promise<unknown> }) {
  const accounts = useMoneyAccounts();
  const fault = useMoneyAccountsFault();
  if (fault !== null) return <FailedNote {...fault} />;
  // The select takes its starting value once, so the form waits for its options.
  if (accounts === null) return <p role="status">{t('loading')}</p>;
  if (accounts === 'hidden') return <p role="alert" className="kit-form-alert">{t('admin.settings.account.cantChange')}</p>;
  const current = typeof setting.value === 'string' ? setting.value : '';
  // Payouts are paid into a bank, never the cash box.
  const options = accounts.filter((a) => setting.key !== 'sales.shopify_bank_account' || !a.cash || a.value === current);
  // A switched-off account stays chosen until the person picks another; the server refuses to save it again.
  if (current !== '' && !options.some((o) => o.value === current)) options.push({ value: current, label: t('admin.settings.account.off'), cash: false });
  return (
    <Form schema={schema} saved={false} messages={MESSAGES} defaultValues={{ account: current, reason: '' }}
      onSubmit={({ account, reason }) => onSave(account === '' ? null : account, reason)}>
      <SelectField name="account" label={setting.label} hint={setting.description} options={options} placeholder={t('admin.settings.account.unset')} />
      <TextAreaField name="reason" label={t('admin.reason')} />
      <FormActions cancel={t('admin.cancel')} submit={t('admin.settings.save')} />
    </Form>
  );
}
