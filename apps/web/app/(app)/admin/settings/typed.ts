'use client';
// A settings picker's search text is one of the form's values (RAD-277): a name typed but not picked is said at Save,
// not dropped, and leaving with it asks.
import { useController } from 'react-hook-form';
import { z } from 'zod';
import { useBoxError } from '../../../../components/ui/form/form.tsx';
import { t } from '../../../../lib/i18n/index.ts';

/** The form's shape plus `typed`; `matters` says when text left in the box would be dropped. */
export function pickedSchema<S extends z.ZodRawShape>(shape: S, matters: (values: z.output<z.ZodObject<S>>) => boolean) {
  return z.object({ ...shape, typed: z.string() }).superRefine((v, ctx) => {
    if ((v as { typed: string }).typed.trim() !== '' && matters(v as z.output<z.ZodObject<S>>)) {
      ctx.addIssue({ code: 'custom', path: ['typed'], message: t('admin.settings.notPicked') });
    }
  });
}

/** What a Picker needs for that text. */
export function useTyped() {
  const { field } = useController<{ typed: string }, 'typed'>({ name: 'typed' });
  return { query: field.value, onQueryChange: field.onChange, invalid: useBoxError('typed').message };
}
