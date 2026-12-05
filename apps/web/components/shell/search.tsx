'use client';
// Search across the app (RAD-208): a button in the top bar and Ctrl+K open one box that finds a party, invoice, quote, job or
// item by name or number and jumps to it. The server answers only what the person may read (GET /search).
import { search } from '@radcore/lib-service/contract';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useApiQuery } from '../../lib/api/query.ts';
import { t } from '../../lib/i18n/index.ts';
import { Dialog } from '../ui/dialog/dialog.tsx';

const HREF = { party: '/admin/parties', invoice: '/sales/invoices', quote: '/sales/quotes', job: '/workshop/jobs', item: '/admin/items' } as const;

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
  const found = useApiQuery(search, { q: asked }, { enabled: open && asked !== '' });
  const hits = open && asked !== '' ? found.data?.hits ?? [] : [];
  return (
    <>
      <button type="button" className="kit-button shell-search" onClick={() => setOpen(true)} aria-keyshortcuts="Control+K">{t('find.open')}</button>
      <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) { setText(''); setAsked(''); } }} title={t('find.title')} description={t('find.hint')}>
        <label>{t('find.label')}
          <input type="search" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" />
        </label>
        <ul className="find-hits" role="list">
          {hits.map((h) => (
            <li key={`${h.kind}-${h.id}`}>
              <Link href={`${HREF[h.kind]}/${h.id}`} onClick={() => setOpen(false)}>
                <span className="kit-badge" data-tone="neutral">{t(`find.kind.${h.kind}`)}</span> {h.title}{h.detail === null ? '' : ` · ${h.detail}`}
              </Link>
            </li>
          ))}
        </ul>
        <p role="status">{asked !== '' && found.data !== undefined && hits.length === 0 ? t('find.none') : ''}</p>
      </Dialog>
    </>
  );
}
