'use client';
// Recording the payment of what is left of an approved month: from Payroll payments, and from Payroll for the Owner's small
// month (RAD-278). It shows the count and the total, never one person's pay (D-20).
import { formatMoney } from '@radcore/lib-common';
import type { listMoneyAccounts } from '@radcore/lib-accounts/contract';
import type { listPayrollMonths } from '@radcore/lib-payroll/contract';
import { z } from 'zod';
import { FormDialog } from '../../../components/ui/dialog/form-dialog.tsx';
import { SelectField } from '../../../components/ui/form/fields.tsx';
import { later } from '../../../components/ui/live-region.tsx';
import { t } from '../../../lib/i18n/index.ts';
import { monthText } from '../../../lib/month.ts';
import { HR_MESSAGES } from './shared.ts';

export type PayMonth = z.output<typeof listPayrollMonths.output>['items'][number];
const schema = z.object({ accountId: z.string().min(1, t('hr.pp.err.account')) });

export function PayDialog({ month, accounts, onClose, pay }: { month: PayMonth | null; accounts: z.output<typeof listMoneyAccounts.output>['items']; onClose: () => void;
  pay: (input: { id: string; accountId: string }) => Promise<unknown> }) {
  return (
    <FormDialog key={month?.id ?? ''} open={month !== null} onOpenChange={(o) => { if (!o) onClose(); }}
      title={t('hr.pp.payFor', { month: monthText(month?.month ?? '') })} description={t(month?.unpaidCount === 1 ? 'hr.pp.confirmOne' : 'hr.pp.confirm', { n: String(month?.unpaidCount ?? 0), total: month?.unpaidTotal == null ? '—' : formatMoney(month.unpaidTotal) })}
      schema={schema} defaultValues={{ accountId: '' }} messages={HR_MESSAGES} cancel={t('admin.cancel')} action={t('hr.pp.pay')}
      onSubmit={async (v) => {
        await pay({ id: month?.id ?? '', accountId: v.accountId });
        onClose();
        later(t('hr.pp.paid'));
      }}>
      <SelectField name="accountId" label={t('hr.pp.account')} placeholder={t('hr.pp.choose')} options={accounts.map((a) => ({ value: a.id, label: a.name }))} />
    </FormDialog>
  );
}
