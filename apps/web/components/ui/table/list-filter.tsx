'use client';
// A list's search box and date range (RAD-208), above the table. Applies on Submit, and its fields are uncontrolled for the
// reason SearchBox's are: what was typed before the scripts loaded is still there, and the fields have no name, so nothing
// typed reaches the address bar.
import { useEffect, useId, useImperativeHandle, useRef, useState, useSyncExternalStore, type Ref } from 'react';
import '../form/form.css';
import { t } from '../../../lib/i18n/index.ts';

export type ListFilterValue = { search?: string; dates?: { from?: string; to?: string } };

// A phone's box is too narrow for the whole hint; the label keeps the full words.
const phone = () => window.matchMedia('(max-width: 48rem)');
const onWidth = (changed: () => void) => { const q = phone(); q.addEventListener('change', changed); return () => q.removeEventListener('change', changed); };

export function ListFilter({ onChange, searchLabel = t('kit.filter.search'), dates, clearRef }: {
  onChange: (value: ListFilterValue) => void; searchLabel?: string | undefined;
  /** The range the page filters by, where it keeps it in its address: shown in the boxes, and followed. */
  dates?: ListFilterValue['dates'];
  /** For a "Clear filters" button elsewhere on the page. */
  clearRef?: Ref<() => void>;
}) {
  const id = useId();
  const narrow = useSyncExternalStore(onWidth, () => phone().matches, () => false);
  const search = useRef<HTMLInputElement>(null);
  const from = useRef<HTMLInputElement>(null);
  const to = useRef<HTMLInputElement>(null);
  // Clear shows only while there is something to clear: a sent search, or a range from the page's address.
  const [sent, setSent] = useState(false);
  const unmark = () => to.current?.setCustomValidity('');
  const [start, end] = [dates?.from, dates?.to];
  // Only when the range changes, so a date typed before the scripts loaded stays.
  const shown = useRef('|');
  useEffect(() => {
    const range = `${start ?? ''}|${end ?? ''}`;
    if (range === shown.current) return;
    shown.current = range;
    [from.current!.value, to.current!.value] = [start ?? '', end ?? ''];
  }, [start, end]);
  // One press puts every field back and shows the whole list again; the cursor moves to the search box, as the button that
  // was pressed goes away with the filter.
  const clear = () => {
    search.current!.form!.reset();
    unmark();
    setSent(false);
    onChange({});
    search.current!.focus();
  };
  useImperativeHandle(clearRef, () => clear);
  return (
    <form role="search" className="kit-search" onSubmit={(e) => {
      e.preventDefault();
      const [text, start, end] = [search.current!.value.trim(), from.current!.value, to.current!.value];
      // The server refuses a range that ends before it starts; say so here, beside the field.
      to.current!.setCustomValidity(start !== '' && end !== '' && start > end ? t('kit.filter.badRange') : '');
      if (!to.current!.reportValidity()) return;
      setSent(text !== '' || start !== '' || end !== '');
      onChange({ ...(text === '' ? {} : { search: text }),
        ...(start === '' && end === '' ? {} : { dates: { ...(start === '' ? {} : { from: start }), ...(end === '' ? {} : { to: end }) } }) });
    }}>
      <div className="kit-field"><label className="visually-hidden" htmlFor={`${id}s`}>{searchLabel}</label>
        <input ref={search} id={`${id}s`} type="search" maxLength={100} autoComplete="off" placeholder={narrow ? t('kit.filter.search.short') : searchLabel} /></div>
      <div className="kit-field"><label htmlFor={`${id}f`}>{t('kit.filter.from.short')}</label>
        <input ref={from} id={`${id}f`} type="date" aria-label={t('kit.filter.from')} onChange={unmark} /></div>
      <div className="kit-field"><label htmlFor={`${id}t`}>{t('kit.filter.to.short')}</label>
        <input ref={to} id={`${id}t`} type="date" aria-label={t('kit.filter.to')} onChange={unmark} /></div>
      <button type="submit" className="kit-button">{t('kit.filter.apply')}</button>
      {!sent && dates === undefined ? null : <button type="button" className="kit-button" onClick={clear}>{t('kit.filter.clear')}</button>}
    </form>
  );
}
