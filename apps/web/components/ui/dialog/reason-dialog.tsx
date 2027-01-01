'use client';
// The one reason dialog for every cancel and reverse (M1-43, WEB-21). RC-134: v1 saved a made-up reason; here the
// action can't be sent until the person has typed their own, and that text is what is sent.
import type { ReactNode } from 'react';
import { z } from 'zod';
import { later } from '../live-region.tsx';
import { TextAreaField } from '../form/fields.tsx';
import { FormDialog } from './form-dialog.tsx';
import { t } from '../../../lib/i18n/index.ts';

// Only "something typed"; the contract's own rules (length and the like) come back as an issue on `reason`.
const schema = z.object({ reason: z.string().trim().min(1, t('kit.reason.required')) });

type ReasonDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What is being done to what: "Cancel invoice INV-0042". */
  title: string;
  /** What else it does, under the title. */
  description?: string;
  /** The confirm button: "Cancel invoice". */
  action: string;
  /** Sends it, for example `cancel.submit({ id, reason })`. An ApiError's issue at ["reason"] shows on the field. */
  onConfirm: (reason: string) => Promise<unknown>;
  /** Said to screen readers once it is done: "Invoice cancelled". */
  done: string;
  /** The screen's wording for the contract's error codes, as on Form. */
  messages?: Partial<Record<string, string>>;
  /** For a change that isn't a cancel or a reversal: the way out says "Cancel". */
  edit?: boolean;
  /** Said above the reason. */
  children?: ReactNode;
};

export function ReasonDialog({ open, onOpenChange, title, description, action, onConfirm, done, messages, edit = false, children }: ReasonDialogProps) {
  const confirm = async ({ reason }: z.output<typeof schema>) => {
    await onConfirm(reason);
    onOpenChange(false);
    later(done);
  };
  return (
    <FormDialog open={open} onOpenChange={onOpenChange} title={title} {...(description === undefined ? {} : { description })}
      schema={schema} defaultValues={{ reason: '' }} onSubmit={confirm} messages={messages} keep={!edit} cancel={t(edit ? 'admin.cancel' : 'kit.reason.keep')} action={action}>
      {children}
      <TextAreaField name="reason" label={t('kit.reason.label')} hint={t('kit.reason.hint')} />
    </FormDialog>
  );
}
