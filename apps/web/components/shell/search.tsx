'use client';
// Search across the app (RAD-208): a button in the top bar and Ctrl+K open one box that finds a party, item, job, lead or
// document by name or number and jumps to it. The server answers only what the person may read (POST /search/find, a read).
import { search } from '@radcore/lib-service/contract';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useApiQuery } from '../../lib/api/query.ts';
import { t, wordedStatus } from '../../lib/i18n/index.ts';
import { Dialog } from '../ui/dialog/dialog.tsx';
import '../ui/form/form.css';

const STATUS: Record<string, string> = { invoice: 'sales.invoice.status', quote: 'sales.quote.status', order: 'sales.order.status',
  delivery: 'sales.delivery.status', purchaseOrder: 'purchases.status', bill: 'purchases.bill.status', lead: 'crm.stage', job: 'jobs.status' };
const HREF = { party: '/admin/parties', invoice: '/sales/invoices', quote: '/sales/quotes', order: '/sales/orders', delivery: '/sales/deliveries',
  purchaseOrder: '/purchases/orders', bill: '/purchases/bills', lead: '/crm/leads', job: '/workshop/jobs', unit: '/stock/units', item: '/admin/items' } as const;

export function Search() {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [asked, setAsked] = useState('');
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // The text is sent a moment after typing stops, so each keystroke isn't a request.
  useEffect(() => {
    const id = setTimeout(() => setAsked(text.trim()), 250);
    return () => clearTimeout(id);
  }, [text]);
  const close = (o: boolean) => { setOpen(o); if (!o) { setText(''); setAsked(''); } };
  const found = useApiQuery(search, { q: asked }, { enabled: open && asked !== '' });
  const say = (kind: string, d: string): string => (STATUS[kind] === undefined ? d : wordedStatus(STATUS[kind], d));
  const hits = open && asked !== '' ? found.data?.hits ?? [] : [];
  return (
    <>
      <button type="button" className="kit-button shell-search" onClick={() => setOpen(true)} aria-keyshortcuts="Control+K">{t('find.open')}</button>
      <Dialog open={open} onOpenChange={close} title={t('find.title')} description={t('find.hint')}>
        <div className="kit-field">
          <label htmlFor="find-q">{t('find.label')}</label>
          <input id="find-q" type="search" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" maxLength={100} />
        </div>
        <ul className="find-hits" role="list">
          {hits.map((h) => (
            <li key={`${h.kind}-${h.id}`}>
              <Link href={`${HREF[h.kind]}/${h.id}`} onClick={() => close(false)}>
                <span className="kit-badge" data-tone="neutral">{t(`find.kind.${h.kind}`)}</span> {h.title}{h.detail === null ? '' : ` · ${say(h.kind, h.detail)}`}
              </Link>
            </li>
          ))}
        </ul>
        {found.error === null || asked === '' ? null : <p role="alert">{t('find.search.failed')}</p>}
        <p role="status">{asked === '' || found.data === undefined ? '' : hits.length === 0 ? t('find.none') : t('find.found', { count: String(hits.length) })}</p>
      </Dialog>
    </>
  );
}
