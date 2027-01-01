'use client';
// Asking to put right a serial after the sale (D-068): the one the sale shows, the one the customer has, and why. Someone
// with stock:approve approves it before anything moves.
import { requestUnitSwap } from '@radcore/lib-sales/contract';
import { z } from 'zod';
import { FormDialog } from '../../../../../components/ui/dialog/form-dialog.tsx';
import { SelectField, TextAreaField, TextField } from '../../../../../components/ui/form/fields.tsx';
import { later } from '../../../../../components/ui/live-region.tsx';
import { useApiMutation } from '../../../../../lib/api/query.ts';
import { t } from '../../../../../lib/i18n/index.ts';
import { SALES_MESSAGES } from '../../shared.tsx';

const CODES = ['swap_not_invoiced', 'not_on_source', 'swap_unit_unavailable', 'chassis_required', 'swap_pending'] as const;
const MESSAGES = { ...SALES_MESSAGES, ...Object.fromEntries(CODES.map((c) => [c, t(`sales.swap.err.${c}`)])) };
const schema = z.object({ unit: z.string().min(1), serialIn: requestUnitSwap.input.shape.serialIn, reason: requestUnitSwap.input.shape.reason });

export function SwapSerial({ id, lines, open, onOpenChange }: { id: string; open: boolean; onOpenChange: (open: boolean) => void;
  lines: readonly { id: string; name: string; serials: readonly string[] }[] }) {
  const ask = useApiMutation(requestUnitSwap, {});
  // A line id and its serial, joined by a space, which an id never holds.
  const units = lines.flatMap((l) => l.serials.map((s) => ({ value: `${l.id} ${s}`, label: `${s} (${l.name})` })));
  return (
    <FormDialog open={open} onOpenChange={onOpenChange} title={t('sales.swap.title')} description={t('sales.swap.body')} schema={schema}
      defaultValues={{ unit: '', serialIn: '', reason: '' }} messages={MESSAGES} cancel={t('sales.cancel')} action={t('sales.swap.send')}
      onSubmit={async ({ unit, serialIn, reason }) => {
        const at = unit.indexOf(' ');
        await ask.submit({ id, deliveryLineId: unit.slice(0, at), serialOut: unit.slice(at + 1), serialIn, reason });
        onOpenChange(false);
        later(t('sales.swap.sent'));
      }}>
      <SelectField name="unit" label={t('sales.swap.wrong')} placeholder={t('sales.swap.wrong.none')} options={units} />
      <TextField name="serialIn" label={t('sales.swap.right')} />
      <TextAreaField name="reason" label={t('sales.reason')} />
    </FormDialog>
  );
}
