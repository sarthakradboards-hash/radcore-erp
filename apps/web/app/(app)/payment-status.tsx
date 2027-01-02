'use client';
// Where an invoice's or a bill's money stands (RAD-223): its badge, the lists' filter on it, and the button to the
// document's journal entries.
import type { PaymentStatus } from '@radcore/lib-common';
import { useMe } from '../../components/shell/session-provider.tsx';
import { RelatedRecords } from '../../components/ui/record/record.tsx';
import '../../components/ui/table/table.css';
import { t } from '../../lib/i18n/index.ts';
import { ChoiceSelect } from './admin/shared.tsx';

const TONES = { not_paid: 'danger', partially_paid: 'warn', paid: 'ok', reversed: 'neutral' } as const;
export const PAYMENT_STATES = ['not_paid', 'partially_paid', 'paid', 'reversed'] as const satisfies readonly PaymentStatus[];
export type PaymentShow = PaymentStatus | 'all';

export function PaymentBadge({ status }: { status: PaymentStatus }) {
  return <span className="kit-badge" data-tone={TONES[status]}>{t(`books.pay.paid.${status}`)}</span>;
}

export function PaymentFilter({ value, onChange }: { value: PaymentShow; onChange: (value: PaymentShow) => void }) {
  return (
    <ChoiceSelect<PaymentShow> label={t('books.pay.paid.label')} value={value} onChange={onChange} options={[
      { value: 'all', label: t('books.pay.paid.any') }, ...PAYMENT_STATES.map((s) => ({ value: s, label: t(`books.pay.paid.${s}`) })),
    ]} />
  );
}

/** The journal, narrowed to this document's entries (a cancelled one's reversals with them), for those who may read it. */
export function JournalButton({ table, id }: { table: 'invoices' | 'purchase_bills' | 'credit_notes'; id: string }) {
  const may = useMe().permissions.includes('journal:read');
  return <RelatedRecords label={t('books.journal.entries')}
    links={may ? [{ label: t('books.journal.entries'), href: `/accounts/journal?sourceTable=${table}&sourceId=${id}` }] : []} />;
}
