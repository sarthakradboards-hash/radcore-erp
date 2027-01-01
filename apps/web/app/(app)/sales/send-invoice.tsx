'use client';
// Sending an invoice (RAD-227, RAD-245, RAD-263; invoices:share): its link by WhatsApp, email or copied, and the links already made, each of
// which can be cancelled. A link's token is shown once, when made (only its hash is kept), so it lives in this page's state and
// the address of the link only: not in a log, the page address or any storage. A link made since the page opened is reused, so
// sending twice leaves one live link; an older one can't be copied again.
import { formatMoment, formatMoney } from '@radcore/lib-common';
import { emailInvoice, getInvoice, listInvoiceLinks, revokeInvoiceLink, shareInvoice } from '@radcore/lib-sales/contract';
import { useCallback, useRef, useState } from 'react';
import { useMe } from '../../../components/shell/session-provider.tsx';
import { Dialog } from '../../../components/ui/dialog/dialog.tsx';
import { later } from '../../../components/ui/live-region.tsx';
import { Table } from '../../../components/ui/table/table.tsx';
import { ApiError } from '../../../lib/api-client.ts';
import { useApiMutation, useApiQuery } from '../../../lib/api/query.ts';
import { t } from '../../../lib/i18n/index.ts';
import { WhatsappSend } from './whatsapp-send.tsx';

type Invoice = { id: string; number: string };

/** When the invoice and its links are read again after Email: the worker makes the link and sends a few seconds later. */
const AFTER_EMAIL_MS = [3000, 8000, 20_000];

type Link = { revokedAt: string | null; expiresAt: string };
const isLive = (l: Link, now: number) => l.revokedAt === null && Date.parse(l.expiresAt) > now;

/** Why a link couldn't be made, emailed or cancelled, in the person's words. */
function refusal(e: unknown, otherwise: string): string {
  const code = e instanceof ApiError ? e.code : null;
  if (code === 'wrong_status') return t('sales.send.notPosted');
  if (code === 'no_email') return t('sales.send.email.err.no_email');
  if (code === 'no_mail_account') return t('sales.send.email.err.no_mail_account');
  if (code === 'emailed_recently') return t('sales.send.email.err.emailed_recently');
  return isRefusal(e) ? t('sales.send.notAllowed') : otherwise;
}

const isRefusal = (e: unknown) => e instanceof ApiError && (e.code === 'forbidden' || e.code === 'not_found');

/** Whether to offer Send: the server answered the invoice's links (the key alone doesn't say whose invoice), or reading them failed
 * some other way, which the dialog says and Send reads again. `errorUpdatedAt` stays set while that second read runs. */
export const mayShare = (q: { data: unknown; error: unknown; errorUpdatedAt: number }) =>
  q.data !== undefined || (q.errorUpdatedAt > 0 && !isRefusal(q.error));

function useInvoiceLink(id: string, enabled: boolean) {
  const links = useApiQuery(listInvoiceLinks, { id }, { enabled });
  const make = useApiMutation(shareInvoice, { invalidates: [listInvoiceLinks] });
  const made = useRef<Promise<{ id: string; url: string }> | null>(null);
  const ask = () => {
    const once = () => make.submit({ id });
    // A first answer that was lost leaves the key used and the answer unkept (answer_not_kept): the key is renewed, so asking
    // once more works, and a link nobody saw does no harm.
    return once().catch((e: unknown) => { if (e instanceof ApiError && e.code === 'answer_not_kept') return once(); throw e; })
      .then((r) => ({ id: r.id, url: `${window.location.origin}${r.path}` }));
  };
  const url = async () => {
    // A link made earlier is handed out again only while the server still lists it live: someone else may have cancelled it.
    if (made.current !== null) {
      const last = await made.current;
      const { data } = await links.refetch({ throwOnError: true });
      if (!data?.items.some((l) => l.id === last.id && isLive(l, Date.now()))) made.current = null;
    }
    made.current ??= ask().catch((e: unknown) => { made.current = null; throw e; });
    return (await made.current).url;
  };
  return { url, links, may: mayShare(links) };
}

function InvoiceWhatsapp({ invoice, total, phone, url }: { invoice: Invoice; total: string; phone: string; url: () => Promise<string> }) {
  return (
    <WhatsappSend title={t('sales.wa.invoice.title')} phone={phone} failed={(e) => refusal(e, t('sales.wa.invoice.err'))}
      text={async () => t('sales.wa.invoice.text', { number: invoice.number, total: formatMoney(total), link: await url() })} />
  );
}

/** The quick bill's WhatsApp part. `phone` is the number the bill already had, if any. */
export function SendWhatsapp({ invoice, total, phone }: { invoice: Invoice; total: string; phone: string }) {
  const may = useMe().permissions.includes('invoices:share');
  const link = useInvoiceLink(invoice.id, may);
  return may ? <InvoiceWhatsapp invoice={invoice} total={total} phone={phone} url={link.url} /> : null;
}

function SendBody({ invoice, total, link }: { invoice: Invoice; total: string; link: ReturnType<typeof useInvoiceLink> }) {
  const { links } = link;
  const revoke = useApiMutation(revokeInvoiceLink, { invalidates: [listInvoiceLinks] });
  const email = useApiMutation(emailInvoice);
  // Only to read it again once sent: the page's "Emailed on" shares this query.
  const record = useApiQuery(getInvoice, { id: invoice.id }, { enabled: false });
  // At a high zoom a refusal can land below what the dialog shows.
  const intoView = useCallback((el: HTMLElement | null) => el?.scrollIntoView({ block: 'nearest' }), []);
  const [copied, setCopied] = useState<string | null>(null);
  // Where focus goes when a link is cancelled: its button is gone.
  const copyButton = useRef<HTMLButtonElement>(null);
  const [problem, setProblem] = useState('');
  // Cancelling a link clears a WhatsApp address that may carry it.
  const [cancelled, setCancelled] = useState(0);
  const copy = () => {
    setProblem('');
    link.url().then((url) => {
      setCopied(url);
      return navigator.clipboard.writeText(url).then(() => later(t('sales.send.copied')), () => later(t('sales.send.select')));
    }, (e: unknown) => setProblem(refusal(e, t('sales.wa.invoice.err'))));
  };
  // To the party's own address, which the server reads: this screen never has it.
  const sendEmail = () => {
    if (email.isPending) return;
    setProblem('');
    email.submit({ id: invoice.id }).then(() => {
      later(t('sales.send.email.queued', { number: invoice.number }));
      for (const ms of AFTER_EMAIL_MS) setTimeout(() => { void links.refetch(); void record.refetch(); }, ms);
    }, (e: unknown) => setProblem(refusal(e, t('sales.send.email.err'))));
  };
  const cancel = (linkId: string) => {
    if (revoke.isPending) return;
    setProblem('');
    revoke.submit({ id: invoice.id, linkId }).then(() => {
      // The copied address and a ready WhatsApp link may be the one cancelled.
      setCopied(null);
      setCancelled((n) => n + 1);
      copyButton.current?.focus();
      later(t('sales.send.cancelled'));
    }, (e: unknown) => setProblem(refusal(e, t('sales.send.cancel.err'))));
  };
  const [now] = useState(() => Date.now());
  const live = (l: Link) => isLive(l, now);
  return (
    <>
      <InvoiceWhatsapp key={cancelled} invoice={invoice} total={total} phone="" url={link.url} />
      <div className="kit-actions kit-actions-stack">
        <button type="button" className="kit-button" onClick={sendEmail}>{t('sales.send.email')}</button>
        <button ref={copyButton} type="button" className="kit-button" onClick={copy}>{t('sales.send.copy')}</button>
      </div>
      {copied === null ? null : (
        <label>{t('sales.send.address')}{' '}<input type="text" readOnly value={copied} onFocus={(e) => e.currentTarget.select()} /></label>
      )}
      {problem === '' ? null : <p ref={intoView} role="alert" className="kit-form-alert">{problem}</p>}
      {/* A failed read is said even over a list read before, which may be out of date. */}
      {links.error === null ? null : <p>{t('sales.send.links.err')}</p>}
      {links.data === undefined ? (links.error === null ? <p>{t('loading')}</p> : null)
        : links.data.items.length === 0 ? <p>{t('sales.send.links.none')}</p> : (
          <Table stack caption={t('sales.send.links')} rows={links.data.items} rowKey={(l) => l.id} columns={[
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

/** The invoice page's Send button: nothing without invoices:share on this invoice. The caller shows it on a posted invoice only. */
export function SendInvoice({ invoice, total }: { invoice: Invoice; total: string }) {
  const may = useMe().permissions.includes('invoices:share');
  const link = useInvoiceLink(invoice.id, may);
  const [open, setOpen] = useState(false);
  // No button until the server has said this person may share this invoice.
  if (!may || !link.may) return null;
  return (
    <>
      <button type="button" className="kit-button" onClick={() => {
        // Read again on each opening: the page read them when it loaded, and links may have been made or cancelled since.
        void link.links.refetch();
        setOpen(true);
      }}>{t('sales.send')}</button>
      <Dialog open={open} onOpenChange={setOpen} title={t('sales.send.title', { number: invoice.number })}>
        <SendBody invoice={invoice} total={total} link={link} />
      </Dialog>
    </>
  );
}
