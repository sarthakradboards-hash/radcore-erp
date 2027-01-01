'use client';
// The one picker (M1-44): a combobox over server search, on cmdk. The server finds the matches, so any record can be
// picked by typing however long the list is (RC-086); the picker never filters on its own. Arrow keys only move the
// highlight, and a choice is made only by Enter or a click (RC-148).
//
//   const [query, setQuery] = useState('');
//   const found = useApiSearch(findParties, query);
//   <Picker label="Party" query={query} onQueryChange={setQuery} options={found.items} loading={found.isFetching}
//     error={found.error} value={party} onChange={setParty} optionKey={(p) => p.id} optionLabel={(p) => p.name} />
import { Command } from 'cmdk';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import '../form/form.css'; // .kit-field
import './picker.css';
import { placeList } from './place.ts';
import { t } from '../../../lib/i18n/index.ts';

type Props<T> = {
  label: string;
  hint?: string;
  /** Words in the empty box, where the hint under it is out of sight (a line table). */
  placeholder?: string | undefined;
  value: T | null;
  onChange: (value: T) => void;
  /** The search text, sent as `filter.search` by useApiSearch. */
  query: string;
  onQueryChange: (text: string) => void;
  options: readonly T[];
  optionKey: (option: T) => string;
  optionLabel: (option: T) => string;
  /** A second line under the label, such as a city or a code. */
  optionDetail?: (option: T) => ReactNode;
  loading?: boolean;
  error?: Error | null;
  /** What the list ends with, such as Create "…" (RAD-221). Not offered while a search is still running, so Enter can't
   * create a record the search was about to find. */
  actions?: readonly { key: string; label: string; onSelect: () => void }[];
  /** In a form: the field's ref (so a refused save can focus the box) and its message (marks the box invalid). */
  fieldRef?: (el: HTMLInputElement | null) => void;
  invalid?: string | undefined;
  /** Must be chosen: a star beside the label, and said to a screen reader. */
  required?: boolean;
};

export function Picker<T>({ label, hint, placeholder, value, onChange, query, onQueryChange, options, optionKey, optionLabel,
  optionDetail, loading = false, error = null, actions = [], fieldRef, invalid, required = false }: Props<T>) {
  const [open, setOpen] = useState(false);
  const pop = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const invalidId = useId();
  const shown = open && query.trim() !== '';
  // Once left, the rows stay as they were: cmdk focuses its own box whenever a list changes under any picker's cursor,
  // so late results took the cursor back (RAD-277).
  const [left, setLeft] = useState<{ options: readonly T[]; loading: boolean; actions: typeof actions } | null>(null);
  const rows = left ?? { options, loading, actions };
  // The highlight is ours: cmdk could keep it on a match that had gone. An arrow or hover holds while the matches are
  // the same ones, else it is the first row.
  const matches = rows.options.map(optionKey).join('\n');
  const [moved, setMoved] = useState({ matches: '', key: '' });
  const [top] = rows.options;
  const [action] = rows.loading ? [] : rows.actions;
  const firstRow = top !== undefined ? optionKey(top) : action === undefined ? '' : `action:${action.key}`;
  const highlight = moved.matches === matches && moved.key !== '' ? moved.key : firstRow;
  // A listbox with nothing to choose fails the accessibility check, so then only the words show (RAD-277).
  const listed = shown && (rows.options.length > 0 || (!rows.loading && rows.actions.length > 0));
  // cmdk always marks its input expanded; say whether the list is really showing.
  useEffect(() => { input.current?.setAttribute('aria-expanded', String(listed)); });
  // cmdk sets aria-activedescendant only after an arrow press, so the option it highlights by itself when results
  // arrive (the only one, often) was never announced (e2e, RAD-54). This follows its highlight instead.
  useEffect(() => {
    const box = input.current;
    const options = list.current;
    if (box === null || options === null) return;
    // A new or newly opened list may start below the screen (RAD-269). Not on hover, which would move it under the pointer.
    let fresh = false;
    const follow = (changes: readonly MutationRecord[] = []) => {
      fresh ||= changes.some((c) => c.type === 'childList' || c.attributeName === 'hidden');
      const id = options.hidden ? undefined : options.querySelector('[cmdk-item][data-selected="true"]')?.id;
      if (id === undefined || id === '') box.removeAttribute('aria-activedescendant');
      else box.setAttribute('aria-activedescendant', id);
      if (fresh && id !== undefined && id !== '' && document.activeElement === box) {
        document.getElementById(id)?.scrollIntoView({ block: 'nearest' });
        fresh = false;
      }
    };
    const watch = new MutationObserver(follow);
    watch.observe(options, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-selected', 'hidden'] });
    follow();
    return () => watch.disconnect();
  }, []);

  // The list's place follows the box as the page, a dialog or the list itself changes.
  useLayoutEffect(() => {
    const box = input.current;
    const over = pop.current;
    const field = box?.closest('.kit-picker');
    if (!shown || box === null || over === null || !field) return;
    over.showPopover?.();
    const place = () => placeList(box, over);
    place();
    const watch = new MutationObserver(place);
    watch.observe(over, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });
    watch.observe(field, { childList: true }); // a refusal's message coming or going
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    window.visualViewport?.addEventListener('resize', place);
    window.visualViewport?.addEventListener('scroll', place);
    return () => {
      watch.disconnect();
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      window.visualViewport?.removeEventListener('resize', place);
      window.visualViewport?.removeEventListener('scroll', place);
      over.hidePopover?.();
    };
  }, [shown]);

  const choose = (option: T) => {
    onChange(option);
    setOpen(false);
    onQueryChange('');
  };

  return (
    <div className="kit-field kit-picker" data-required={required || undefined}>
      <Command label={label} shouldFilter={false} value={highlight} onValueChange={(key) => setMoved({ matches, key })}
        onKeyDown={(e) => {
          // Escape closes the list first; a dialog the picker sits in closes on the next Escape.
          if (e.key === 'Escape' && shown) { e.preventDefault(); setOpen(false); }
          // Closed with typed text in the box (a save refused from here, by Enter): the arrow brings the list back.
          if (e.key === 'ArrowDown' && !shown && value === null && query.trim() !== '') { e.preventDefault(); setOpen(true); }
          // Until the answer for this text is in, the rows are the last text's: a fast typist or a scanner would pick a
          // wrong record (RAD-277). cmdk leaves a prevented Enter alone.
          // A closed list's rows are still in the page, so Enter would pick the marked one unseen.
          if (e.key === 'Enter' && (!shown || (query.trim() !== '' && loading))) e.preventDefault();
          // cmdk scrolls only when the highlight moves, so with one match, or at an end, an arrow left it off screen.
          if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && shown) {
            requestAnimationFrame(() => list.current?.querySelector('[cmdk-item][data-selected="true"]')?.scrollIntoView({ block: 'nearest' }));
          }
        }}>
        {/* data-open: something shows over the page (a list, or only words), so a dialog leaves Escape to it. */}
        <Command.Input data-open={shown || undefined} placeholder={placeholder} aria-invalid={invalid !== undefined || undefined} aria-required={required || undefined}
          ref={(el) => {
            input.current = el;
            fieldRef?.(el);
          }}
          aria-describedby={[hint !== undefined && hintId, invalid !== undefined && invalidId].filter(Boolean).join(' ') || undefined}
          // While it is open the box holds what was typed, even nothing, so clearing it never puts the picked name back.
          value={open || value === null ? query : optionLabel(value)}
          onFocus={(e) => {
            setLeft(null);
            e.currentTarget.select();
            // A refusal sends the cursor back to typed text that was never picked: its list comes with it (RAD-277).
            if (invalid !== undefined && value === null && query.trim() !== '') setOpen(true);
          }}
          // WebKit drops that selection on the click's mouseup, and typing then added to the old text (RAD-269).
          onMouseDown={(e) => {
            if (document.activeElement === e.currentTarget) return;
            e.preventDefault();
            e.currentTarget.focus();
          }} onBlur={() => { setOpen(false); setLeft(rows); setMoved({ matches: '', key: '' }); }}
          onValueChange={(text) => { setOpen(true); onQueryChange(text); }} />
        {/* Pressing an option would blur the input and close the list before the click lands. */}
        <div ref={pop} popover="manual" className="kit-picker-pop" hidden={!shown} onMouseDown={(e) => e.preventDefault()}>
          <div aria-live="polite">
            {rows.options.length > 0 ? null : rows.loading ? <div className="kit-picker-note">{t('kit.picker.searching')}</div>
              : error === null ? <div className="kit-picker-note">{t('kit.picker.none', { query: query.trim() })}</div> : null}
          </div>
          <Command.List ref={list} hidden={!listed}>
          {rows.options.map((option) => (
            <Command.Item key={optionKey(option)} value={optionKey(option)} onSelect={() => choose(option)}>
              <span>{optionLabel(option)}</span>
              {optionDetail === undefined ? null : <span className="kit-picker-detail">{optionDetail(option)}</span>}
            </Command.Item>
          ))}
          {rows.loading ? null : rows.actions.map((a) => (
            <Command.Item key={a.key} value={`action:${a.key}`} onSelect={() => { setOpen(false); a.onSelect(); }}>{a.label}</Command.Item>
          ))}
          </Command.List>
        </div>
      </Command>
      {hint === undefined ? null : <p id={hintId} className="kit-field-hint">{hint}</p>}
      {invalid === undefined ? null : <p id={invalidId} className="kit-field-error">{invalid}</p>}
      {error === null ? null : <p role="alert" className="kit-field-error">{t('kit.picker.error')}</p>}
    </div>
  );
}
