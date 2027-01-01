'use client';
// The desk's uploads (RAD-180 on lib-platform's job_photo and job_signature file kinds): a file goes straight to the
// bucket and is checked by the server, then the form holds its id. Photos are up to 3 pictures; a signature is drawn
// on a canvas and sent as a PNG.
import { jobPhotoFiles, jobSignatureFiles } from '@radcore/lib-platform/contract';
import { useId, useRef, useState } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { ApiError } from '../../../../lib/api-client.ts';
import { useApiMutation } from '../../../../lib/api/query.ts';
import { BucketRefused, postToBucket } from '../../../../lib/files/post-to-bucket.ts';
import { t } from '../../../../lib/i18n/index.ts';
import { useBoxError } from '../../../../components/ui/form/form.tsx';

type Files = Pick<typeof jobPhotoFiles, 'startUpload' | 'confirmUpload'>;

/** Sends one file: started, posted to the bucket, confirmed. Answers its id, or throws what the screen words. */
function useUpload(files: Files) {
  const start = useApiMutation(files.startUpload);
  const confirm = useApiMutation(files.confirmUpload);
  return async (blob: Blob, filename: string): Promise<string> => {
    const { id, url, fields } = await start.submit({ filename, contentType: blob.type });
    await postToBucket(url, fields, blob);
    await confirm.submit({ id });
    return id;
  };
}

const problemOf = (e: unknown) => (e instanceof BucketRefused ? t('jobs.err.upload') : e instanceof ApiError ? e.envelope.message : t('jobs.err.offline'));

/** Up to 3 photos, each uploaded as it is chosen; the form holds their ids as `photoIds`. */
export function PhotoPicker() {
  const inputId = useId();
  const { control, setValue } = useFormContext<{ photoIds: string[] }>();
  const ids = useWatch({ control, name: 'photoIds' });
  const upload = useUpload(jobPhotoFiles);
  const [state, setState] = useState({ busy: false, problem: '' });
  const { invalid, error } = useBoxError('photoIds');
  const add = async (file: File) => {
    if (!jobPhotoFiles.startUpload.input.shape.contentType.options.includes(file.type)) { setState({ busy: false, problem: t('jobs.err.photoType') }); return; }
    setState({ busy: true, problem: '' });
    try {
      setValue('photoIds', [...ids, await upload(file, file.name)], { shouldDirty: true, shouldValidate: true });
      setState({ busy: false, problem: '' });
    } catch (e) {
      setState({ busy: false, problem: problemOf(e) });
    }
  };
  return (
    <fieldset>
      <legend>{t('jobs.intake.photos')}</legend>
      <p className="kit-field-hint">{t('jobs.intake.photos.hint')}</p>
      <p role="status">{t('jobs.intake.photos.count', { n: String(ids.length) })}</p>
      <div className="kit-search">
      {ids.map((id, i) => (
        <button key={id} type="button" className="kit-button" {...(ids.length >= 3 && i === 0 ? invalid : {})}
          onClick={() => setValue('photoIds', ids.filter((x) => x !== id), { shouldDirty: true, shouldValidate: true })}>
          {t('jobs.intake.photos.remove', { n: String(i + 1) })}
        </button>
      ))}
      {ids.length >= 3 ? null : (
        <>
          <label htmlFor={inputId}>{t('jobs.intake.photos.add')}</label>
          <input id={inputId} type="file" accept={jobPhotoFiles.startUpload.input.shape.contentType.options.join(',')} disabled={state.busy} {...invalid}
            onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (f !== undefined) void add(f); }} />
        </>
      )}
      </div>
      {state.busy ? <p role="status">{t('jobs.intake.uploading')}</p> : null}
      {state.problem === '' ? null : <p role="alert" className="kit-form-alert">{state.problem}</p>}
      {error}
    </fieldset>
  );
}

/** A signature drawn on a canvas, then accepted: uploaded as a PNG, its id held in the form as `name`. */
export function SignaturePad({ name, label }: { name: 'customerSignatureId' | 'receiverSignatureId'; label: string }) {
  // Its refusal lands in this pad, and the cursor on "Use signature".
  const { invalid, error } = useBoxError(name);
  const { control, setValue } = useFormContext<Record<typeof name, string>>();
  const id = useWatch({ control, name });
  const upload = useUpload(jobSignatureFiles);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const inked = useRef(false);
  const [state, setState] = useState({ busy: false, problem: '' });
  const at = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return [(e.clientX - box.left) * (e.currentTarget.width / box.width), (e.clientY - box.top) * (e.currentTarget.height / box.height)] as const;
  };
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const g = e.currentTarget.getContext('2d');
    if (g === null) return;
    drawing.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    g.lineWidth = 3; g.lineCap = 'round'; g.strokeStyle = '#000';
    g.beginPath(); g.moveTo(...at(e));
  };
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const g = e.currentTarget.getContext('2d');
    if (!drawing.current || g === null) return;
    g.lineTo(...at(e)); g.stroke();
    inked.current = true;
    setValue(name, '', { shouldDirty: true });
  };
  const clear = () => {
    const c = canvas.current;
    c?.getContext('2d')?.clearRect(0, 0, c.width, c.height);
    inked.current = false;
    setValue(name, '', { shouldDirty: true });
    setState({ busy: false, problem: '' });
  };
  const accept = () => {
    const c = canvas.current;
    if (c === null || !inked.current) { setState({ busy: false, problem: t('jobs.intake.sign.empty') }); return; }
    setState({ busy: true, problem: '' });
    c.toBlob((blob) => {
      if (blob === null) { setState({ busy: false, problem: t('jobs.err.upload') }); return; }
      upload(blob, `${name}.png`).then((fileId) => { setValue(name, fileId, { shouldDirty: true, shouldValidate: true }); setState({ busy: false, problem: '' }); },
        (e: unknown) => setState({ busy: false, problem: problemOf(e) }));
    }, 'image/png');
  };
  return (
    <fieldset className="kit-field">
      <legend>{label}</legend>
      <p className="kit-field-hint">{t('jobs.intake.sign.hint')}</p>
      <canvas ref={canvas} width={600} height={200} role="img" aria-label={label} className="signature-pad"
        onPointerDown={down} onPointerMove={move} onPointerUp={() => { drawing.current = false; }} onPointerCancel={() => { drawing.current = false; }} />
      <div className="kit-actions">
        <button type="button" className="kit-button kit-button-link" onClick={clear}>{t('jobs.intake.sign.clear')}</button>
        <button type="button" className="kit-button" disabled={state.busy} onClick={accept} {...invalid}>{t('jobs.intake.sign.accept')}</button>
      </div>
      {id === '' ? null : <p role="status">{t('jobs.intake.sign.accepted')}</p>}
      {error}
      {state.busy ? <p role="status">{t('jobs.intake.uploading')}</p> : null}
      {state.problem === '' ? null : <p role="alert" className="kit-form-alert">{state.problem}</p>}
    </fieldset>
  );
}
