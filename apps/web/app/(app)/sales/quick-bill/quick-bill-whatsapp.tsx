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
import { useApiMutation } from '../../../../lib/api/query.ts';
import { t } from '../../../../lib/i18n/index.ts';
import type { Sold } from './quick-bill-done.tsx';

/** The ten digits of an Indian mobile number typed with or without +91 (spaces and dashes allowed), or null. */
export function indianMobile(raw: string): string | null {
  const digits = raw.replaceAll(/[\s-]/g, '').replace(/^\+?91/, '');
  return /^[6-9][0-9]{9}$/.test(digits) ? digits : null;
}

export function SendWhatsapp({ sold, phone }: { sold: Sold; phone: string }) {
  const may = useMe().permissions.includes('invoices:share');
  const make = useApiMutation(shareInvoice, {});
  const [number, setNumber] = useState(phone);
  const [address, setAddress] = useState<string | null>(null);
  const [problem, setProblem] = useState('');
  const [opened, setOpened] = useState(false);
  if (!may) return null;
  const go = () => {
    const mobile = indianMobile(number);
    if (mobile === null) { setProblem(t('sales.quick.wa.err.phone')); return; }
    if (make.isPending) return;
    setProblem('');
    setOpened(false);
    make.submit({ id: sold.invoice.id }).then((r) => {
      const text = t('sales.quick.wa.text', { number: sold.invoice.number, total: formatMoney(sold.total), link: `${window.location.origin}${r.path}` });
      setAddress(`https://wa.me/91${mobile}?text=${encodeURIComponent(text)}`);
      later(t('sales.quick.wa.ready'));
    }, () => setProblem(t('sales.quick.wa.err')));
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
