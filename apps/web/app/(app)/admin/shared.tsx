'use client';
import { useId, type ReactNode } from 'react';
// Pieces the admin screens share (RAD-57). The server decides who may do what (M1-14 to M1-18): the screens only
// grey out what its flags say and word its error codes; they hold no permission rule of their own.
import { AUDIT_RANGE_MAX_DAYS } from '@radcore/lib-platform/contract';
import { z } from 'zod';
import { ApiError } from '../../../lib/api-client.ts';
import { FormDialog } from '../../../components/ui/dialog/form-dialog.tsx';
import { later } from '../../../components/ui/live-region.tsx';
import { t } from '../../../lib/i18n/index.ts';
import './admin.css';

const CODES = ['own_account', 'last_admin', 'role_not_grantable', 'email_taken', 'role_not_editable', 'matrix_changed',
  'unknown_permission', 'permission_not_held', 'current_session', 'basics_required', 'permission_not_for_role',
  'name_taken', 'role_in_use', 'role_not_deletable', 'not_a_template', 'code_taken', 'label_in_use',
  'sku_taken', 'barcode_taken', 'unknown_category', 'unknown_unit', 'chassis_needs_serial', 'gstin_taken', 'sell_to_franchise'] as const;
/** The admin contracts' error codes in the screen's words, for Form's and ReasonDialog's `messages`. */
export const MESSAGES: Partial<Record<string, string>> = Object.fromEntries(CODES.map((c) => [c, t(`admin.err.${c}`)]));
MESSAGES['range_too_long'] = t('admin.err.range_too_long', { days: String(AUDIT_RANGE_MAX_DAYS) });
// A refusal that only means the list on screen was stale (someone else got there first).
for (const c of ['not_invited', 'already_disabled', 'not_disabled']) MESSAGES[c] = t('admin.listStale');

/** A row of buttons that filter a list, drawn as tabs (RAD-207): one is pressed, and a count shows beside its name when
 * the page has one. Pressing only filters; it never changes data. */
export function ChoiceButtons<V extends string>({ label, value, options, onChange }: {
  label: string; value: V; options: readonly { value: V; label: string; count?: number }[]; onChange: (value: V) => void;
}) {
  return (
    <div role="group" aria-label={label} className="kit-actions admin-choices kit-tabs">
      {options.map((o) => (
        <button key={o.value} type="button" className="kit-button" aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}>{o.label}{o.count === undefined ? null : <span className="kit-tab-n"> {o.count}</span>}</button>
      ))}
    </div>
  );
}

/** A list filter as a labelled dropdown, in the tool row (RAD-277). The label stands beside the box, not round it, so the
 * options' words stay out of its name. */
export function ChoiceSelect<V extends string>({ label, value, options, onChange }: {
  label: string; value: V; options: readonly { value: V; label: string }[]; onChange: (value: V) => void;
}) {
  const id = useId();
  return (
    <div className="kit-list-group">
      <label htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value as V)}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  );
}

const nothing = z.object({});

/** A refusal that only asks (`stock_held`): the next press sends the yes. The dialog shows what the server said. */
export const askAgain = (asked: (yes: true) => void) => (e: unknown): never => {
  if (e instanceof ApiError && e.code === 'stock_held') asked(true);
  throw e;
};

/** Asks before an action that takes no reason (ending sessions). A refusal shows in the dialog, worded. */
export function ConfirmDialog({ open, onOpenChange, title, body, action, onConfirm, done, keep = false, messages = MESSAGES, children }: {
  children?: ReactNode;
  open: boolean; onOpenChange: (open: boolean) => void; title: string; body: string; action: string;
  onConfirm: () => Promise<string | void>; done: string; /** The action cancels, deletes or reverses a record, so the way out says "Keep it". */ keep?: boolean; messages?: Partial<Record<string, string>>;
}) {
  return (
    <FormDialog open={open} onOpenChange={onOpenChange} title={title} description={body} schema={nothing} defaultValues={{}}
      messages={messages} keep={keep} cancel={t(keep ? 'kit.reason.keep' : 'admin.cancel')} action={action} onSubmit={async () => {
        const said = await onConfirm();
        onOpenChange(false);
        later(said ?? done);
      }}>{children}</FormDialog>
  );
}
