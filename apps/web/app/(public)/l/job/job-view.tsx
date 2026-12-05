'use client';
// The customer's job: where it stands, and the estimate while it waits, which they may decline with a reason. The server decides
// what is shown (no staff name, no cost); the page shows what it is given and works nothing out.
import { formatMoney } from '@radcore/lib-common';
import { declineJobLink, viewJobLink } from '@radcore/lib-service/contract';
import { useState, useSyncExternalStore } from 'react';
import { z } from 'zod';
import { takeLinkToken } from '../../../../components/auth/link-token.ts';
import { TextAreaField } from '../../../../components/ui/form/fields.tsx';
import { Form, SubmitButton } from '../../../../components/ui/form/form.tsx';
import { Table } from '../../../../components/ui/table/table.tsx';
import { useApiMutation, useApiQuery } from '../../../../lib/api/query.ts';
import { t, type MessageKey } from '../../../../lib/i18n/index.ts';
import { asPrice } from '../../../(app)/admin/decimal.ts';

// The token is taken once per link and remembered (taking it clears the address bar); a new fragment means another link.
let taken: string | null | undefined;
function linkToken(): string | null | undefined {
  if (typeof window === 'undefined') return undefined;
  if (taken === undefined || window.location.hash !== '') taken = takeLinkToken();
  return taken;
}
const subscribe = (notify: () => void) => {
  window.addEventListener('hashchange', notify);
  return () => window.removeEventListener('hashchange', notify);
};

const STATUSES = ['diagnosis', 'quote', 'approval', 'repair', 'ready'];
const MESSAGES: Partial<Record<string, string>> = {
  wrong_status: t('service.public.err.moved'), version_changed: t('service.public.err.moved'),
};
const schema = z.object({ reason: declineJobLink.input.shape.reason });

type View = NonNullable<ReturnType<typeof useApiQuery<typeof viewJobLink>>['data']>;

function Decline({ token, version, done }: { token: string; version: number; done: () => void }) {
  const decline = useApiMutation(declineJobLink, { invalidates: [viewJobLink] });
  return (
    <Form schema={schema} saved={false} messages={MESSAGES} defaultValues={{ reason: '' }}
      onSubmit={async (v) => { await decline.submit({ token, version, reason: v.reason }); done(); }}>
      <TextAreaField name="reason" label={t('service.public.decline.reason')} />
      <SubmitButton>{t('service.public.decline')}</SubmitButton>
    </Form>
  );
}

function Job({ v, token }: { v: View; token: string }) {
  const [declined, setDeclined] = useState(false);
  const e = v.estimate;
  return (
    <>
      <h1>{v.number === null ? t('service.public.title') : t('service.public.title.number', { number: v.number })}</h1>
      <p>{t(`service.public.status.${STATUSES.includes(v.status) ? v.status : 'other'}` as MessageKey)}</p>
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
          <Decline token={token} version={e.version} done={() => setDeclined(true)} />
        </section>
      )}
      {declined ? <p role="status">{t('service.public.declined')}</p> : null}
    </>
  );
}

export function JobView() {
  const token = useSyncExternalStore(subscribe, linkToken, () => undefined);
  const q = useApiQuery(viewJobLink, { token: token ?? '' }, { enabled: typeof token === 'string', staleTime: Infinity });
  if (token === undefined) return <p role="status">{t('sales.public.loading')}</p>;
  if (token === null || q.error !== null) return <p role="alert">{t('sales.public.bad')}</p>;
  if (q.data === undefined) return <p role="status">{t('sales.public.loading')}</p>;
  return <Job v={q.data} token={token} />;
}
