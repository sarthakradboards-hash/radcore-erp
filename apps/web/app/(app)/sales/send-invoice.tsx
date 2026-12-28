'use client';
// Sending an invoice (RAD-227, RAD-245; invoices:share): its link by WhatsApp or copied, and the links already made, each of
// which can be cancelled. A link's token is shown once, when made (only its hash is kept), so it lives in this page's state and
// the address of the link only: not in a log, the page address or any storage. A link made since the page opened is reused, so
// sending twice leaves one live link; an older one can't be copied again.
import { formatMoment, formatMoney } from '@radcore/lib-common';
import { listInvoiceLinks, revokeInvoiceLink, shareInvoice } from '@radcore/lib-sales/contract';
import { useRef, useState } from 'react';
import { useMe } from '../../../components/shell/session-provider.tsx';
import { Dialog } from '../../../components/ui/dialog/dialog.tsx';
import { later } from '../../../components/ui/live-region.tsx';
import { Table } from '../../../components/ui/table/table.tsx';
import { ApiError } from '../../../lib/api-client.ts';
import { useApiMutation, useApiQuery } from '../../../lib/api/query.ts';
import { t } from '../../../lib/i18n/index.ts';
import { WhatsappSend } from './whatsapp-send.tsx';

type Invoice = { id: string; number: string };

function useInvoiceLink(id: string) {
  const make = useApiMutation(shareInvoice, { invalidates: [listInvoiceLinks] });
  const made = useRef<Promise<{ id: string; url: string }> | null>(null);
  const ask = () => {
    const once = () => make.submit({ id });
    // A first answer that was lost leaves the key used and the answer unkept (answer_not_kept): the key is renewed, so asking
    // once more works, and a link nobody saw does no harm.
    return once().catch((e: unknown) => { if (e instanceof ApiError && e.code === 'answer_not_kept') return once(); throw e; })
      .then((r) => ({ id: r.id, url: `${window.location.origin}${r.path}` }));
  };
  return {
    url: () => {
      made.current ??= ask().catch((e: unknown) => { made.current = null; throw e; });
      return made.current.then((l) => l.url);
    },
    /** A cancelled link is never handed out again. */
    forget: (linkId: string) => { void made.current?.then((l) => { if (l.id === linkId) made.current = null; }, () => undefined); },
  };
}

function InvoiceWhatsapp({ invoice, total, phone, url }: { invoice: Invoice; total: string; phone: string; url: () => Promise<string> }) {
  return (
    <WhatsappSend title={t('sales.wa.invoice.title')} phone={phone} failed={t('sales.wa.invoice.err')}
      text={async () => t('sales.wa.invoice.text', { number: invoice.number, total: formatMoney(total), link: await url() })} />
  );
}

/** The quick bill's WhatsApp part. `phone` is the number the bill already had, if any. */
export function SendWhatsapp({ invoice, total, phone }: { invoice: Invoice; total: string; phone: string }) {
  const may = useMe().permissions.includes('invoices:share');
  const link = useInvoiceLink(invoice.id);
  return may ? <InvoiceWhatsapp invoice={invoice} total={total} phone={phone} url={link.url} /> : null;
}

function SendBody({ invoice, total, link }: { invoice: Invoice; total: string; link: ReturnType<typeof useInvoiceLink> }) {
  const links = useApiQuery(listInvoiceLinks, { id: invoice.id });
  const revoke = useApiMutation(revokeInvoiceLink, { invalidates: [listInvoiceLinks] });
  const [copied, setCopied] = useState<string | null>(null);
  const [problem, setProblem] = useState('');
  // Cancelling a link clears a WhatsApp address that may carry it.
  const [cancelled, setCancelled] = useState(0);
  const copy = () => {
    setProblem('');
    link.url().then((url) => {
      setCopied(url);
      return navigator.clipboard.writeText(url).then(() => later(t('sales.send.copied')), () => later(t('sales.send.select')));
    }, () => setProblem(t('sales.wa.invoice.err')));
  };
  const cancel = (linkId: string) => {
    if (revoke.isPending) return;
    setProblem('');
    revoke.submit({ id: invoice.id, linkId }).then(() => {
      link.forget(linkId);
      setCopied(null);
      setCancelled((n) => n + 1);
      later(t('sales.send.cancelled'));
    }, () => setProblem(t('sales.send.cancel.err')));
  };
  const [now] = useState(() => Date.now());
  const live = (l: { revokedAt: string | null; expiresAt: string }) => l.revokedAt === null && Date.parse(l.expiresAt) > now;
  return (
    <>
      <InvoiceWhatsapp key={cancelled} invoice={invoice} total={total} phone="" url={link.url} />
      <div className="kit-actions"><button type="button" className="kit-button" onClick={copy}>{t('sales.send.copy')}</button></div>
      {copied === null ? null : (
        <label>{t('sales.send.address')}{' '}<input type="text" readOnly value={copied} onFocus={(e) => e.currentTarget.select()} /></label>
      )}
      {problem === '' ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
      {links.data === undefined ? <p>{links.error === null ? t('loading') : t('sales.send.links.err')}</p>
        : links.data.items.length === 0 ? <p>{t('sales.send.links.none')}</p> : (
          <Table caption={t('sales.send.links')} rows={links.data.items} rowKey={(l) => l.id} columns={[
            { header: t('sales.send.col.made'), cell: (l) => formatMoment(l.createdAt) },
            { header: t('sales.send.col.by'), cell: (l) => l.createdByName ?? t('sales.send.someone') },
            { header: t('sales.send.col.state'), cell: (l) => l.revokedAt !== null ? t('sales.send.state.cancelled')
              : t(live(l) ? 'sales.send.state.open' : 'sales.send.state.expired', { when: formatMoment(l.expiresAt) }) },
            { header: t('sales.send.col.action'), cell: (l) => live(l) ? (
              <button type="button" className="kit-button" aria-label={t('sales.send.cancel.label', { when: formatMoment(l.createdAt) })}
                onClick={() => cancel(l.id)}>{t('sales.send.cancel')}</button>
            ) : '' },
          ]} />
        )}
    </>
  );
}

/** The invoice page's Send button: nothing without invoices:share. The caller shows it on a posted invoice only. */
export function SendInvoice({ invoice, total }: { invoice: Invoice; total: string }) {
  const may = useMe().permissions.includes('invoices:share');
  const link = useInvoiceLink(invoice.id);
  const [open, setOpen] = useState(false);
  if (!may) return null;
  return (
    <>
      <button type="button" className="kit-button" onClick={() => setOpen(true)}>{t('sales.send')}</button>
      <Dialog open={open} onOpenChange={setOpen} title={t('sales.send.title', { number: invoice.number })}>
        <SendBody invoice={invoice} total={total} link={link} />
      </Dialog>
    </>
  );
}
