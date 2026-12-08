'use client';
// The customer's counter form (RAD-181, ADR-011 §2, §7): no sign-in, behind Turnstile as the enquiry form is. Sending it
// stores an `at_counter` job and answers its reference and an upload token; the chosen pictures and the drawn signature
// then go to the form with that token (each straight to the bucket, then one confirm). If an upload fails the form is
// still sent: the page says so and the counter takes the device as it is.
import { submitCounterForm, listCounterFormModels, startFormPhoto, startFormSignature, confirmFormFiles } from '@radcore/lib-service/contract';
import { useId, useRef, useState } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { z } from 'zod';
import { SelectField, TextAreaField, TextField } from '../../../components/ui/form/fields.tsx';
import { Form } from '../../../components/ui/form/form.tsx';
import { useApiMutation, useApiQuery } from '../../../lib/api/query.ts';
import { postToBucket } from '../../../lib/files/post-to-bucket.ts';
import { t } from '../../../lib/i18n/index.ts';
import { Captcha, CaptchaError } from '../enquiry/enquiry-form.tsx';

const shape = submitCounterForm.input.shape;
/** An empty box means none given: the contract takes null. */
const orNull = <T extends z.ZodType<unknown, string | null>>(inner: T) => z.string().trim().transform((s) => (s === '' ? null : s)).pipe(inner);
const schema = z.object({
  name: shape.name, phone: shape.phone, email: orNull(shape.email), city: orNull(shape.city), pincode: orNull(shape.pincode),
  itemId: orNull(shape.itemId), modelText: orNull(shape.modelText), productTypeId: orNull(shape.productTypeId), serialNo: orNull(shape.serialNo),
  colour: orNull(shape.colour), issue: shape.issue, captcha: z.string().min(1, t('crm.public.captcha.needed')).pipe(shape.captcha),
}).refine((j) => j.itemId !== null || j.modelText !== null, { path: ['modelText'], message: t('counter.public.err.model') });
const MESSAGES: Partial<Record<string, string>> = {
  captcha_failed: t('counter.public.err.captcha_failed'), rate_limited: t('counter.public.err.rate_limited'), not_a_model: t('counter.public.err.not_a_model'),
};
const PHOTO_TYPES = startFormPhoto.input.shape.contentType.options;

/** Send is aria-disabled and does nothing while the Turnstile token is awaited (not `disabled`, which drops it from the tab
 * order); the hint under the widget says why. */
function SendButton() {
  const { formState: { isSubmitting } } = useFormContext();
  const waiting = useWatch<{ captcha: string }, 'captcha'>({ name: 'captcha' }) === '';
  return (
    <button type="submit" className="kit-button kit-button-primary" aria-disabled={isSubmitting || waiting || undefined} aria-busy={isSubmitting}
      aria-describedby={waiting ? 'send-wait' : undefined} onClick={(e) => { if (waiting) e.preventDefault(); }}>
      {t('counter.public.send')}
    </button>
  );
}

const STEPS: Partial<Record<string, readonly [number, number]>> = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] };

/** The signature canvas, also the tracking page's: drawing is kept in the canvas and read out as a PNG by its form. The arrow keys draw too. */
export function SignatureCanvas({ canvasRef, inkedRef, label = t('counter.public.sign'), hint = t('counter.public.sign.hint'), onDraw }: {
  canvasRef: React.RefObject<HTMLCanvasElement | null>; inkedRef: React.RefObject<boolean>; label?: string; hint?: string; onDraw?: () => void }) {
  const hintId = useId();
  const drawing = useRef(false);
  const pen = useRef<[number, number]>([300, 100]);
  const at = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return [(e.clientX - box.left) * (e.currentTarget.width / box.width), (e.clientY - box.top) * (e.currentTarget.height / box.height)] as const;
  };
  const clear = () => { canvasRef.current?.getContext('2d')?.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height); inkedRef.current = false; onDraw?.(); };
  const stroke = (g: CanvasRenderingContext2D) => { g.stroke(); inkedRef.current = true; onDraw?.(); };
  const style = (g: CanvasRenderingContext2D) => { g.lineWidth = 3; g.lineCap = 'round'; g.strokeStyle = '#000'; };
  return (
    <fieldset className="kit-field">
      <legend>{label}</legend>
      <p className="kit-field-hint" id={hintId}>{hint}</p>
      {/* `application`: it takes the arrow keys itself, so a screen reader hands them through. */}
      <canvas ref={canvasRef} width={600} height={200} role="application" aria-label={label} aria-describedby={hintId} className="signature-pad" tabIndex={0}
        onKeyDown={(e) => {
          const step = STEPS[e.key];
          const g = e.currentTarget.getContext('2d');
          if (step === undefined || g === null) return;
          e.preventDefault();
          style(g); g.beginPath(); g.moveTo(...pen.current);
          pen.current = [Math.min(590, Math.max(10, pen.current[0] + step[0])), Math.min(190, Math.max(10, pen.current[1] + step[1]))];
          g.lineTo(...pen.current); stroke(g);
        }}
        onPointerDown={(e) => {
          const g = e.currentTarget.getContext('2d');
          if (g === null) return;
          drawing.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          style(g);
          g.beginPath(); g.moveTo(...at(e));
        }}
        onPointerMove={(e) => {
          const g = e.currentTarget.getContext('2d');
          if (!drawing.current || g === null) return;
          g.lineTo(...at(e)); stroke(g);
        }}
        onPointerUp={() => { drawing.current = false; }} onPointerCancel={() => { drawing.current = false; }} />
      <button type="button" className="kit-button" onClick={clear}>{t('counter.public.sign.clear')}</button>
    </fieldset>
  );
}

export function CounterForm({ siteKey }: { siteKey: string }) {
  const models = useApiQuery(listCounterFormModels, {});
  const send = useApiMutation(submitCounterForm);
  const startPhoto = useApiMutation(startFormPhoto);
  const startSignature = useApiMutation(startFormSignature);
  const confirm = useApiMutation(confirmFormFiles);
  const [photos, setPhotos] = useState<File[]>([]);
  const [photoProblem, setPhotoProblem] = useState('');
  const [done, setDone] = useState<{ reference: string; filesFailed: boolean } | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const inked = useRef(false);

  if (done !== null) {
    return (
      <div role="status" className="admin-notice" tabIndex={-1} ref={(el) => el?.focus()}>
        <p>{t('counter.public.sent')}</p>
        <p><strong>{done.reference}</strong></p>
        {done.filesFailed ? <p>{t('counter.public.sent.files')}</p> : null}
      </div>
    );
  }
  const signatureBlob = () => new Promise<Blob | null>((resolve) => {
    if (!inked.current || canvas.current === null) resolve(null); else canvas.current.toBlob(resolve, 'image/png');
  });
  /** Each file is started, posted to the bucket, then all are confirmed once; false if any step failed. */
  const sendFiles = async (token: string): Promise<boolean> => {
    const sig = await signatureBlob();
    if (photos.length === 0 && sig === null) return true;
    try {
      for (const f of photos) {
        const up = await startPhoto.submit({ token, filename: f.name, contentType: f.type as (typeof PHOTO_TYPES)[number] });
        await postToBucket(up.url, up.fields, f);
      }
      if (sig !== null) {
        const up = await startSignature.submit({ token, filename: 'signature.png', contentType: 'image/png' });
        await postToBucket(up.url, up.fields, sig);
      }
      await confirm.submit({ token });
      return true;
    } catch {
      return false;
    }
  };
  const itemOptions = (models.data?.items ?? []).map((i) => ({ value: i.itemId, label: i.name }));
  const typeOptions = (models.data?.types ?? []).map((ty) => ({ value: ty.id, label: ty.name }));
  return (
    <Form aria-labelledby="counter-title" schema={schema} saved={false} messages={MESSAGES}
      defaultValues={{ name: '', phone: '', email: '', city: '', pincode: '', itemId: '', modelText: '', productTypeId: '', serialNo: '', colour: '', issue: '', captcha: '' }}
      onSubmit={async (v) => {
        try {
          const { reference, token } = await send.submit(v);
          setDone({ reference, filesFailed: !(await sendFiles(token)) });
        } catch (e) {
          setResetKey((k) => k + 1); // a token is used once, sent or refused
          throw e;
        }
      }}>
      <TextField name="name" label={t('counter.public.name')} autoComplete="name" />
      <TextField name="phone" label={t('counter.public.phone')} hint={t('counter.public.phone.hint')} type="tel" inputMode="tel" autoComplete="tel" />
      <TextField name="email" label={t('counter.public.email')} type="email" autoComplete="email" />
      <TextField name="city" label={t('counter.public.city')} autoComplete="address-level2" />
      <TextField name="pincode" label={t('counter.public.pincode')} inputMode="numeric" autoComplete="postal-code" />
      <SelectField name="itemId" label={t('counter.public.model')} options={itemOptions} placeholder={t('counter.public.model.pick')} />
      <TextField name="modelText" label={t('counter.public.modelText')} />
      <SelectField name="productTypeId" label={t('counter.public.productType')} options={typeOptions} placeholder={t('counter.public.productType.pick')} />
      <TextField name="serialNo" label={t('counter.public.serial')} />
      <TextField name="colour" label={t('counter.public.colour')} />
      <TextAreaField name="issue" label={t('counter.public.issue')} />
      <fieldset className="kit-field">
        <legend>{t('counter.public.photos')}</legend>
        <p role="status">{t('counter.public.photos.count', { n: String(photos.length) })}</p>
        {photos.map((f, i) => (
          <button key={`${f.name}-${i}`} type="button" className="kit-button" onClick={() => setPhotos(photos.filter((_, j) => j !== i))}>
            {t('counter.public.photos.remove', { n: String(i + 1) })}
          </button>
        ))}
        {photos.length >= 3 ? null : (
          <input type="file" accept={PHOTO_TYPES.join(',')} aria-label={t('counter.public.photos')}
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (f === undefined) return;
              if (!(PHOTO_TYPES as readonly string[]).includes(f.type)) { setPhotoProblem(t('counter.public.err.photoType')); return; }
              setPhotoProblem('');
              setPhotos([...photos, f]);
            }} />
        )}
        {photoProblem === '' ? null : <p role="alert" className="kit-form-alert">{photoProblem}</p>}
      </fieldset>
      <SignatureCanvas canvasRef={canvas} inkedRef={inked} />
      <Captcha siteKey={siteKey} resetKey={resetKey} hint={{ id: 'send-wait', text: t('counter.public.send.wait') }} />
      <CaptchaError />
      <SendButton />
    </Form>
  );
}
