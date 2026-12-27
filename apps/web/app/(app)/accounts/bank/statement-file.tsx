'use client';
// A statement-kind file, chosen, sent straight to the bucket, then checked by the server (RAD-168); the form keeps its id as `fileId`.
// The bank statement and the settlement report (RAD-201) both use it.
import { statementFiles } from '@radcore/lib-platform/contract';
import { useId, useState } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { useFieldName } from '../../../../components/ui/form/form.tsx';
import { ApiError } from '../../../../lib/api-client.ts';
import { useApiMutation } from '../../../../lib/api/query.ts';
import { BucketRefused, postToBucket } from '../../../../lib/files/post-to-bucket.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { BANK_MESSAGES, UPLOADABLE, uploadType } from './statement-values.ts';

/** The bank's file: chosen, sent straight to the bucket, then checked by the server; the form keeps its id. */
export function StatementFile({ label = t('books.bank.file'), onFile }: { label?: string; onFile?: (file: File | null) => void }) {
  const inputId = useId();
  const { control, setValue, clearErrors, formState: { errors } } = useFormContext<{ fileId: string }>();
  // Shown to the form, so with no file chosen its own message is the one shown, not "report it".
  useFieldName('fileId');
  const fileId = useWatch({ control, name: 'fileId' });
  const start = useApiMutation(statementFiles.startUpload);
  const confirm = useApiMutation(statementFiles.confirmUpload);
  const [state, setState] = useState<{ busy: boolean; problem: string }>({ busy: false, problem: '' });
  const add = async (file: File) => {
    // The old file is gone the moment another is picked: until this one is confirmed no id or name stands for any file, so a
    // screen can never show one file and send another.
    setValue('fileId', '');
    // The last save's refusal ("refused when it was checked") was about that file, not this one (RAD-239).
    clearErrors('root.server');
    onFile?.(null);
    const kind = uploadType(file);
    if ('problem' in kind) {
      setState({ busy: false, problem: t(`books.bank.file.err.${kind.problem}`) });
      return;
    }
    setState({ busy: true, problem: '' });
    try {
      const { id, url, fields } = await start.submit({ filename: file.name, contentType: kind.contentType });
      await postToBucket(url, fields, file);
      await confirm.submit({ id });
      setValue('fileId', id, { shouldDirty: true, shouldValidate: true });
      onFile?.(file);
      setState({ busy: false, problem: '' });
    } catch (e) {
      setState({ busy: false, problem: e instanceof BucketRefused ? t('books.bank.file.err.bucket')
        : e instanceof ApiError ? (BANK_MESSAGES[e.code] ?? e.envelope.issues[0]?.message ?? e.envelope.message) : t('books.bank.file.err.offline') });
    }
  };
  const missing = errors.fileId?.message;
  return (
    <div className="kit-field">
      <label htmlFor={inputId}>{label}</label>
      <p className="kit-hint">{fileId === '' ? t('books.bank.file.hint') : t('books.bank.file.checking')}</p>
      <input id={inputId} type="file" accept={['.csv', '.xlsx', ...UPLOADABLE].join(',')} disabled={state.busy}
        onChange={(e) => { const f = e.currentTarget.files?.[0]; if (f !== undefined) void add(f); }} />
      {state.busy ? <p role="status">{t('books.bank.file.uploading')}</p> : null}
      {state.problem === '' ? null : <p role="alert" className="kit-form-alert">{state.problem}</p>}
      {missing === undefined || state.problem !== '' ? null : <p className="kit-field-error">{missing}</p>}
    </div>
  );
}
