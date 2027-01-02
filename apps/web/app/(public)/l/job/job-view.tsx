'use client';
// The customer's job: where it stands, and the estimate while it waits, which they may decline with a reason. The server decides
// what is shown (no staff name, no cost); the page shows what it is given and works nothing out.
import { formatDate, formatMoney, formatRate } from '@radcore/lib-common';
import { approveJobLink, confirmJobPhotos, declineJobLink, startJobPhoto, startJobSignature, viewJobLink, viewJobReceipts } from '@radcore/lib-service/contract';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { ApiError } from '../../../../lib/api-client.ts';
import { useLinkToken } from '../../../../components/auth/link-token.ts';
import { CheckboxField, TextAreaField, TextField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { Table, TabTitle } from '../../../../components/ui/table/table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { SignatureCanvas } from '../../counter/counter-form.tsx';
import { photoMessage, photoType } from './photo-errors.ts';
import { postToBucket } from '../../../../lib/files/post-to-bucket.ts';
import { t, type MessageKey } from '../../../../lib/i18n/index.ts';
import { stillKey } from '../../../../lib/still-key.ts';
import { dated } from '../../../../components/ui/dated.tsx';
import '../invoice/invoice.css';

const STATUSES = ['diagnosis', 'quote', 'approval', 'repair', 'parts', 'ready', 'handed_back', 'returned', 'cancelled'];
const PHOTO_TYPES = startJobPhoto.input.shape.contentType.options;
type Answer = 'approved' | 'declined' | 'closed';
// The job has moved on (answered in another tab, or cancelled): the form is about to go, so the word is kept up at the Job.
const closed = (e: unknown, done: (how: Answer) => void) => { if (e instanceof ApiError && e.envelope.code === 'wrong_status') done('closed'); };
const MESSAGES: Partial<Record<string, string>> = {
  wrong_status: t('service.public.err.answered'), version_changed: t('service.public.err.moved'),
  signature_missing: t('service.public.err.signature_missing'), not_ready: t('service.public.err.not_ready'), upload_refused: t('service.public.err.upload_refused'),
};
const schema = z.object({ reason: declineJobLink.input.shape.reason });
const approveSchema = z.object({ name: z.string().trim().min(1, { message: t('service.public.approve.name.empty') }).max(100), agreed: z.boolean().refine((v) => v, { message: t('service.public.approve.tick') }) });

type View = NonNullable<ReturnType<typeof useApiQuery<typeof viewJobLink>>['data']>;

function Approve({ token, version, done, reload }: { token: string; version: number; done: (how: Answer) => void; reload: () => void }) {
  const approve = useApiMutation(approveJobLink, { invalidates: [viewJobLink] });
  const start = useApiMutation(startJobSignature);
  const confirm = useApiMutation(confirmJobPhotos);
  const canvas = useRef<HTMLCanvasElement>(null);
  const inked = useRef(false);
  /** `of`: the version "Signature added" was said for, so it is not shown under a later one. A refusal's reason has none. */
  const [note, setNote] = useState<{ ok: boolean; text: string; of?: number } | null>(null);
  const [busy, setBusy] = useState(false);
  // A revised estimate is signed afresh: the drawing was for the old version. Not a `key` on the form, which would lose a
  // refusal's reason as the new version loads.
  useEffect(() => {
    canvas.current?.getContext('2d')?.clearRect(0, 0, canvas.current.width, canvas.current.height);
    inked.current = false;
  }, [version]);
  /** The drawing goes up when it is added, so its file check is done by the time the customer presses Approve. */
  const add = async () => {
    const blob = inked.current ? await new Promise<Blob | null>((resolve) => canvas.current?.toBlob(resolve, 'image/png')) : null;
    if (blob === null) { setNote({ ok: false, text: t('service.public.sign.empty') }); return; }
    setBusy(true);
    try {
      const up = await start.submit({ token, version, filename: 'signature.png', contentType: 'image/png' });
      await postToBucket(up.url, up.fields, blob);
      await confirm.submit({ token });
      setNote({ ok: true, text: t('service.public.sign.added'), of: version });
    } catch (e) {
      closed(e, done);
      reload();
      setNote({ ok: false, text: e instanceof ApiError && e.envelope.code === 'version_changed' ? t('service.public.err.moved') : t('service.public.sign.failed') });
    }
    setBusy(false);
  };
  return (
    <Form schema={approveSchema} saved={false} messages={MESSAGES} defaultValues={{ name: '', agreed: false }}
      onSubmit={async (v) => {
        try {
          await approve.submit({ token, version, name: v.name, agreed: true });
        } catch (e) {
          closed(e, done);
          reload(); // as in Decline: the estimate moved on, so show the latest
          throw e;
        }
        done('approved');
      }}>
      <TextField name="name" label={t('service.public.approve.name')} autoComplete="name" />
      <SignatureCanvas canvasRef={canvas} inkedRef={inked} label={t('service.public.sign')} hint={t('service.public.sign.hint')} onDraw={() => setNote(null)} />
      <button type="button" className="kit-button" aria-disabled={busy} onClick={() => { if (!busy) void add(); }}>{t('service.public.sign.add')}</button>
      {note === null || (note.of !== undefined && note.of !== version) ? null : <p role={note.ok ? 'status' : 'alert'}>{note.text}</p>}
      <CheckboxField name="agreed" label={t('service.public.approve.agree')} />
      <SubmitButton>{t('service.public.approve')}</SubmitButton>
    </Form>
  );
}

function Decline({ token, version, done, reload }: { token: string; version: number; done: (how: Answer) => void; reload: () => void }) {
  const decline = useApiMutation(declineJobLink, { invalidates: [viewJobLink] });
  return (
    <Form schema={schema} saved={false} messages={MESSAGES} defaultValues={{ reason: '' }}
      onSubmit={async (v) => {
        try {
          await decline.submit({ token, version, reason: v.reason });
        } catch (e) {
          closed(e, done);
          reload(); // The estimate moved on: show the latest in place, since the token has left the address and the page can't be reloaded.
          throw e;
        }
        done('declined');
      }}>
      <TextAreaField name="reason" label={t('service.public.decline.reason')} />
      <SubmitButton>{t('service.public.decline')}</SubmitButton>
    </Form>
  );
}

function Lines({ q, caption }: { q: Pick<NonNullable<View['quotation']>, 'lines' | 'total' | 'gst'>; caption: string }) {
  return (
    <>
      <Table stack caption={caption} rows={q.lines} rowKey={(l) => String(l.lineNo)} columns={[
        { header: t('service.public.col.item'), cell: (l) => l.name },
        { header: t('service.public.col.qty'), numeric: true, cell: (l) => String(l.count) },
        { header: t('service.public.col.rate'), numeric: true, cell: (l) => formatRate(l.rate) },
        { header: t('service.public.col.amount'), numeric: true, cell: (l) => formatMoney(l.amount) },
      ]} />
      <p>{t('service.public.total', { total: formatMoney(q.total) })}</p>
      {q.gst === null ? null : (
        <>
          <p>{t('service.public.gst', { amount: formatMoney(q.gst.tax) })}</p>
          {/[1-9]/.test(q.gst.roundOff) ? <p>{t('service.public.roundOff', { amount: formatMoney(q.gst.roundOff) })}</p> : null}
          <p><strong>{t('service.public.withGst', { total: formatMoney(q.gst.total) })}</strong></p>
        </>
      )}
    </>
  );
}

/** One photo at a time: presigned, posted straight to the bucket, then confirmed; the page is read again for the count. */
function Photos({ token, n, reload }: { token: string; n: number; reload: () => void }) {
  const start = useApiMutation(startJobPhoto);
  const confirm = useApiMutation(confirmJobPhotos);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <section>
      <h2>{t('service.public.photos')}</h2>
      <p>{t('service.public.photos.count', { n: String(n) })}</p>
      {n >= 3 ? null : (
        <>
          <label htmlFor="job-photo">{t('service.public.photos.pick')}</label>
          <input id="job-photo" type="file" accept={PHOTO_TYPES.join(',')} aria-disabled={busy}
            onChange={async (e) => {
              const f = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (busy || f === undefined) return;
              const type = photoType(f);
              if (!(PHOTO_TYPES as readonly string[]).includes(type)) { setNote({ ok: false, text: t('service.public.photos.failed') }); return; }
              setBusy(true);
              setNote({ ok: true, text: t('service.public.photos.busy') });
              try {
                const up = await start.submit({ token, filename: f.name, contentType: type as (typeof PHOTO_TYPES)[number] });
                await postToBucket(up.url, up.fields, f.slice(0, f.size, type));
                await confirm.submit({ token });
                setNote({ ok: true, text: t('service.public.photos.added') });
              } catch (err) {
                setNote({ ok: false, text: photoMessage(err) });
              }
              setBusy(false);
              reload();
            }} />
        </>
      )}
      {note === null ? null : <p role={note.ok ? 'status' : 'alert'}>{note.text}</p>}
    </section>
  );
}

function Job({ v, token, reload }: { v: View; token: string; reload: () => void }) {
  const [answered, setAnswered] = useState<Answer | null>(null);
  const result = useRef<HTMLParagraphElement>(null);
  // The form is gone once answered: focus goes to the result line, so a keyboard or screen-reader user isn't left on nothing.
  useEffect(() => { if (answered !== null) result.current?.focus(); }, [answered]);
  const e = v.estimate;
  return (
    <>
      <h1>{v.number === null ? t('service.public.title') : t('service.public.title.number', { number: v.number })}</h1>
      <p>{t(`service.public.status.${v.status === 'ready' && v.outcome === 'not_repaired' ? 'ready_not_repaired' : STATUSES.includes(v.status) ? v.status : 'other'}` as MessageKey)}</p>
      <p>{dated(t('service.public.device', { model: v.model, date: formatDate(v.receivedAt.slice(0, 10)) }))}</p>
      {v.amountDue === null ? null : <p><strong>{t('service.public.due', { amount: formatMoney(v.amountDue) })}</strong></p>}
      {e === null ? null : (
        <section>
          <h2>{t('service.public.estimate')}</h2>
          {/* The heading above already says it, so the table's caption is for screen readers only. */}
          <TabTitle.Provider value={t('service.public.estimate')}><Lines q={e} caption={t('service.public.estimate')} /></TabTitle.Provider>
          <Approve token={token} version={e.version} done={setAnswered} reload={reload} />
          <h3>{t('service.public.decline.or')}</h3>
          <Decline token={token} version={e.version} done={setAnswered} reload={reload} />
        </section>
      )}
      {v.canAddPhotos ? <Photos token={token} n={v.photos} reload={reload} /> : null}
      {v.receipt === null && (v.quotation === null || e !== null) ? null : (
        <section>
          <h2>{t('service.public.documents')}</h2>
          {v.receipt === null ? null : (
            <div>
              <h3>{t('service.public.doc.receipt')}</h3>
              <p>{t('service.public.doc.receipt.issue', { issue: v.receipt.issue })}</p>
              {v.receipt.serialNo === null ? null : <p>{t('service.public.doc.receipt.serial', { serial: v.receipt.serialNo })}</p>}
              {v.receipt.colour === null ? null : <p>{t('service.public.doc.receipt.colour', { colour: v.receipt.colour })}</p>}
              {v.receipt.itemsLeft.length === 0 ? null : <p>{t('service.public.doc.receipt.left', { items: v.receipt.itemsLeft.join(', ') })}</p>}
            </div>
          )}
          {v.quotation === null || e !== null ? null : (
            <div>
              <h3>{t('service.public.doc.quotation', { version: String(v.quotation.version), status: t(`service.public.doc.status.${v.quotation.status}` as MessageKey) })}</h3>
              <Lines q={v.quotation} caption={t('service.public.estimate')} />
              {v.approvedStill === null ? null : <p><strong>{t(`service.public.${stillKey(v.approvedStill, v.status)}`, { total: formatMoney(v.approvedStill) })}</strong></p>}
            </div>
          )}
        </section>
      )}
      {answered === null ? null : <p role="status" tabIndex={-1} ref={result}>{t(`service.public.${answered}` as MessageKey)}</p>}
    </>
  );
}

/** The payment receipts of the bill, once there are any. */
function Receipts({ token }: { token: string }) {
  const q = useApiQuery(viewJobReceipts, { token }, { staleTime: Infinity });
  // A failed read says so: hiding the section would look like no payment was taken.
  if (q.error !== null) return <p role="alert">{t('service.public.receipts.err')}</p>;
  const list = q.data?.receipts ?? [];
  if (list.length === 0) return null;
  return (
    <section>
      <h2>{t('service.public.receipts')}</h2>
      <ul>{list.map((r) => <li key={r.number}>{dated(t('service.public.receipt.line', { number: r.number, date: formatDate(r.businessDate), amount: formatMoney(r.amount) }))}</li>)}</ul>
    </section>
  );
}

export function JobView() {
  const token = useLinkToken();
  const q = useApiQuery(viewJobLink, { token: token ?? '' }, { enabled: typeof token === 'string', staleTime: Infinity });
  if (token === undefined) return <p role="status">{t('service.public.loading')}</p>;
  if (token === null || q.error !== null) return <p role="alert">{t('service.public.bad')}</p>;
  if (q.data === undefined) return <p role="status">{t('service.public.loading')}</p>;
  return <><Job v={q.data} token={token} reload={q.refetch} /><Receipts token={token} /></>;
}
