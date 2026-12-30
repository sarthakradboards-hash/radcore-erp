'use client';
// A dialog that is one form (RAD-177): the title, the fields, and a close button beside the submit. Every add, edit,
// cancel and confirm dialog is this shape; the screen keeps its own onSubmit (what it sends, closes and says).
import type { ReactNode } from 'react';
import type { DefaultValues, FieldValues } from 'react-hook-form';
import type { z } from 'zod';
import { Form, SubmitButton } from '../form/form.tsx';
import { CloseButton, Dialog } from './dialog.tsx';

/** A form's last row: a button that closes the dialog, then the submit. */
export function FormActions({ cancel, submit, note }: { cancel: ReactNode; submit: ReactNode; note?: string | undefined }) {
  return (
    <>
      {note === undefined ? null : <p className="kit-note-body">{note}</p>}
      <div className="kit-actions">
        {note === undefined ? null : <p className="kit-actions-note">{note}</p>}
        <CloseButton>{cancel}</CloseButton>
        <SubmitButton>{submit}</SubmitButton>
      </div>
    </>
  );
}

type FormDialogProps<I extends FieldValues, O extends FieldValues> = {
  /** Left out for a dialog that is mounted only while it is open. */
  open?: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  /** A short line at the foot, beside the buttons. */
  note?: string;
  schema: z.ZodType<O, I>;
  defaultValues: DefaultValues<I>;
  onSubmit: (values: O) => Promise<unknown>;
  messages?: Partial<Record<string, string>> | undefined;
  /** The close button's words and the submit's. */
  cancel: ReactNode;
  action: ReactNode;
  children?: ReactNode;
};

export function FormDialog<I extends FieldValues, O extends FieldValues>(
  { open = true, onOpenChange, title, description, note, schema, defaultValues, onSubmit, messages, cancel, action, children }: FormDialogProps<I, O>,
) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={title} {...(description === undefined ? {} : { description })}>
      <Form schema={schema} defaultValues={defaultValues} saved={false} onSubmit={onSubmit} {...(messages === undefined ? {} : { messages })}>
        {children}
        <FormActions cancel={cancel} submit={action} note={note} />
      </Form>
    </Dialog>
  );
}
