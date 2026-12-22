'use client';
// Send the finished bill by WhatsApp, click to send (RAD-227, ADR-011 §7): a fresh invoice link is made (invoices:share), then an
// "Open WhatsApp" link to wa.me with the message typed in is shown; the cashier presses send in WhatsApp. The link is made first and
// opened by the person's own click, so no browser blocks a window opened after a request. We only know WhatsApp was opened, never that
// the message went. The link's token lives in this component's state and the address of the link only: not in a log, the page
// address or any storage. The number is typed (or the one the bill already had); no stored phone is read or unmasked here.
import { formatMoney } from '@radcore/lib-common';
import { shareInvoice } from '@radcore/lib-sales/contract';
import { useState } from 'react';
import { useMe } from '../../../../components/shell/session-provider.tsx';
import { later } from '../../../../components/ui/live-region.tsx';
import { ApiError } from '../../../../lib/api-client.ts';
import { useApiMutation } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';

/** The ten digits of an Indian mobile number typed with or without +91 (spaces and dashes allowed), or null. */
export function indianMobile(raw: string): string | null {
  const typed = raw.replaceAll(/[\s-]/g, '');
  // 91 is the country code only before all ten digits: a ten-digit number is the whole number, whatever it begins with.
  const digits = /^\+?91[0-9]{10}$/.test(typed) ? typed.slice(-10) : typed;
  return /^[6-9][0-9]{9}$/.test(digits) ? digits : null;
}

export function SendWhatsapp({ invoice, total, phone }: { invoice: { id: string; number: string }; total: string; phone: string }) {
  const may = useMe().permissions.includes('invoices:share');
  const make = useApiMutation(shareInvoice, {});
  const [number, setNumber] = useState(phone);
  const [address, setAddress] = useState<string | null>(null);
  // The link made for this bill is reused when the number changes, so a bill leaves one live link, not one per press.
  const [path, setPath] = useState<string | null>(null);
  const [problem, setProblem] = useState('');
  const [opened, setOpened] = useState(false);
  if (!may) return null;
  const go = () => {
    const mobile = indianMobile(number);
    if (mobile === null) { setProblem(t('sales.quick.wa.err.phone')); return; }
    if (make.isPending) return;
    setProblem('');
    setOpened(false);
    const show = (link: string) => {
      const text = t('sales.quick.wa.text', { number: invoice.number, total: formatMoney(total), link: `${window.location.origin}${link}` });
      setAddress(`https://wa.me/91${mobile}?text=${encodeURIComponent(text)}`);
      later(t('sales.quick.wa.ready'));
    };
    if (path !== null) { show(path); return; }
    // A first answer that was lost leaves the key used and the answer unkept (answer_not_kept): the key is renewed, so asking once more works,
    // and a link nobody saw does no harm.
    const ask = () => make.submit({ id: invoice.id });
    ask().catch((e: unknown) => { if (e instanceof ApiError && e.code === 'answer_not_kept') return ask(); throw e; }).then((r) => { setPath(r.path); show(r.path); }, () => setProblem(t('sales.quick.wa.err')));
  };
  return (
    <section aria-labelledby="quick-wa">
      <h3 id="quick-wa">{t('sales.quick.wa.title')}</h3>
      <label>
        {t('sales.quick.wa.phone')}
        <input type="tel" inputMode="tel" autoComplete="off" value={number} aria-describedby="quick-wa-hint"
          onChange={(e) => { setNumber(e.target.value); setAddress(null); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } }} />
      </label>
      <p id="quick-wa-hint" className="kit-field-hint">{t('sales.quick.wa.phone.hint')}</p>
      <div className="kit-actions">
        <button type="button" className="kit-button" aria-disabled={make.isPending || undefined} onClick={go}>{t('sales.quick.wa.make')}</button>
        {address === null ? null : (
          <a className="kit-button kit-button-primary" href={address} target="_blank" rel="noopener noreferrer" onClick={() => setOpened(true)}>
            {t('sales.quick.wa.open')}
          </a>
        )}
      </div>
      {problem === '' ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
      {opened ? <p role="status">{t('sales.quick.wa.opened')}</p> : null}
    </section>
  );
}
