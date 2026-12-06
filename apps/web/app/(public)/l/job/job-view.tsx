'use client';
// The customer's job: where it stands, and the estimate while it waits, which they may decline with a reason. The server decides
// what is shown (no staff name, no cost); the page shows what it is given and works nothing out.
import { formatDate, formatMoney } from '@radcore/lib-common';
import { approveJobLink, declineJobLink, viewJobLink, viewJobReceipts } from '@radcore/lib-service/contract';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { ApiError } from '../../../../lib/api-client.ts';
import { useLinkToken } from '../../../../components/auth/link-token.ts';
import { CheckboxField, TextAreaField, TextField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { Table } from '../../../../components/ui/table/table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../lib/i18n/index.ts';
import { asPrice } from '../../../(app)/admin/decimal.ts';
import '../invoice/invoice.css';

const STATUSES = ['diagnosis', 'quote', 'approval', 'repair', 'ready', 'cancelled'];
type Answer = 'approved' | 'declined' | 'closed';
// The job has moved on (answered in another tab, or cancelled): the form is about to go, so the word is kept up at the Job.
const closed = (e: unknown, done: (how: Answer) => void) => { if (e instanceof ApiError && e.envelope.code === 'wrong_status') done('closed'); };
const MESSAGES: Partial<Record<string, string>> = {
  wrong_status: t('service.public.err.answered'), version_changed: t('service.public.err.moved'),
};
const schema = z.object({ reason: declineJobLink.input.shape.reason });
const approveSchema = z.object({ name: z.string().trim().min(1, { message: t('service.public.approve.name.empty') }).max(100), agreed: z.boolean().refine((v) => v, { message: t('service.public.approve.tick') }) });

type View = NonNullable<ReturnType<typeof useApiQuery<typeof viewJobLink>>['data']>;

function Approve({ token, version, done, reload }: { token: string; version: number; done: (how: Answer) => void; reload: () => void }) {
  const approve = useApiMutation(approveJobLink, { invalidates: [viewJobLink] });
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
      {e === null ? null : (
        <section>
          <h2>{t('service.public.estimate')}</h2>
          <Table caption={t('service.public.estimate')} rows={e.lines} rowKey={(l) => String(l.lineNo)} columns={[
            { header: t('service.public.col.item'), cell: (l) => l.name },
            { header: t('service.public.col.qty'), numeric: true, cell: (l) => String(l.count) },
            { header: t('service.public.col.rate'), numeric: true, cell: (l) => asPrice(l.rate) },
            { header: t('service.public.col.amount'), numeric: true, cell: (l) => formatMoney(l.amount) },
          ]} />
          <p><strong>{t('service.public.total', { total: formatMoney(e.total) })}</strong></p>
          <Approve token={token} version={e.version} done={setAnswered} reload={reload} />
          <h3>{t('service.public.decline.or')}</h3>
          <Decline token={token} version={e.version} done={setAnswered} reload={reload} />
        </section>
      )}
      {answered === null ? null : <p role="status" tabIndex={-1} ref={result}>{t(`service.public.${answered}` as MessageKey)}</p>}
    </>
  );
}

/** The payment receipts of the bill, once there are any. */
function Receipts({ token }: { token: string }) {
  const q = useApiQuery(viewJobReceipts, { token }, { staleTime: Infinity });
  const list = q.data?.receipts ?? [];
  if (list.length === 0) return null;
  return (
    <section>
      <h2>{t('service.public.receipts')}</h2>
      <ul>{list.map((r) => <li key={r.number}>{t('service.public.receipt.line', { number: r.number, date: formatDate(r.businessDate), amount: formatMoney(r.amount) })}</li>)}</ul>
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
