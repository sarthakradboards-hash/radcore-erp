'use client';
// Send a message by WhatsApp, click to send (RAD-227, ADR-011 §7): the message is worked out (it may make a link first), then an
// "Open WhatsApp" link to wa.me with it typed in is shown; the person presses send in WhatsApp. The link is made first and opened
// by the person's own click, so no browser blocks a window opened after a request. We only know WhatsApp was opened, never that
// the message went. The address lives in this component's state and the link only. The number is typed (or the one the caller
// already had); no stored phone is read or unmasked here.
import { useId, useRef, useState } from 'react';
import { later } from '../../../components/ui/live-region.tsx';
import { t } from '../../../lib/i18n/index.ts';

/** The ten digits of an Indian mobile number typed with or without +91 (spaces and dashes allowed), or null. */
export function indianMobile(raw: string): string | null {
  const typed = raw.replaceAll(/[\s-]/g, '');
  // 91 is the country code only before all ten digits: a ten-digit number is the whole number, whatever it begins with.
  const digits = /^\+?91[0-9]{10}$/.test(typed) ? typed.slice(-10) : typed;
  return /^[6-9][0-9]{9}$/.test(digits) ? digits : null;
}

/** `text` works out the message when the button is pressed; `failed` is what to say when it can't. */
export function WhatsappSend({ title, phone, text, failed }: { title: string; phone: string; text: () => Promise<string>; failed: (e: unknown) => string }) {
  const id = useId();
  const [number, setNumber] = useState(phone);
  const [address, setAddress] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [opened, setOpened] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  const [invalid, setInvalid] = useState(false);
  const go = () => {
    const mobile = indianMobile(number);
    if (mobile === null) { setProblem(t('sales.wa.err.phone')); setInvalid(true); box.current?.focus(); return; }
    if (busy) return;
    setBusy(true);
    setProblem('');
    setOpened(false);
    text().then((message) => {
      setAddress(`https://wa.me/91${mobile}?text=${encodeURIComponent(message)}`);
      later(t('sales.wa.ready'));
    }, (e: unknown) => setProblem(failed(e))).finally(() => setBusy(false));
  };
  return (
    <section className="wa-send" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`}>{title}</h3>
      <div className="kit-field">
        <label htmlFor={`${id}-phone`}>{t('sales.wa.phone')}</label>
        <input id={`${id}-phone`} ref={box} type="tel" inputMode="tel" autoComplete="off" value={number} aria-invalid={invalid || undefined} aria-describedby={`${id}-hint`}
          onChange={(e) => { setNumber(e.target.value); setAddress(null); setInvalid(false); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } }} />
        <p id={`${id}-hint`} className="kit-field-hint">{t('sales.wa.phone.hint')}</p>
      </div>
      <div className="kit-actions kit-actions-stack">
        <button type="button" className="kit-button" aria-disabled={busy || undefined} onClick={go}>{t('sales.wa.make')}</button>
        {address === null ? null : (
          <a className="kit-button kit-button-primary" href={address} target="_blank" rel="noopener noreferrer" onClick={() => setOpened(true)}>
            {t('sales.wa.open')}
          </a>
        )}
      </div>
      {problem === '' ? null : <p role="alert" className="kit-form-alert">{problem}</p>}
      {opened ? <p role="status">{t('sales.wa.opened')}</p> : null}
    </section>
  );
}
