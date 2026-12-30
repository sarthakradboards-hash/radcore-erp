'use client';
// A record chosen with the kit's Picker, kept in the form as its id (RAD-125): the customer of a document, and the item
// of a line. The server finds the matches as the person types. `initial` is the record already chosen (an edit), so the
// box shows its name before anything is typed. The form checks the id with the contract's own schema.
import { formatDate } from '@radcore/lib-common';
import { useState } from 'react';
import { useController } from 'react-hook-form';
import { useFieldName, useRequired } from '../../../components/ui/form/form.tsx';
import { Picker } from '../../../components/ui/picker/picker.tsx';
import type { Masters } from '../masters-create.tsx';

/** The record a box names: the one just picked, while the form's value is still its id; otherwise the one the value's id
 * stands for (`initial`). A line removed from a list leaves the lines after it with their own boxes, so the box must
 * follow the value it sits on, never a position or a stale pick. */
export function shownOption<T extends { id: string }>(picked: T | null, initial: T | null, value: unknown): T | null {
  return picked !== null && picked.id === value ? picked : initial;
}

type Found<T> = { items: readonly T[]; isFetching: boolean; error: Error | null };

const noMasters: Masters = () => ({ actions: [], dialog: null });

export function PickedField<T extends { id: string }>({ name, label, hint, placeholder, initial, useSearch, optionLabel, optionDetail, masters = noMasters }: {
  name: string; label: string; hint?: string; placeholder?: string; initial: T | null;
  /** A hook: the screen's search over the record's list, from `useApiSearch`. */
  useSearch: (query: string) => Found<T>;
  optionLabel: (option: T) => string;
  optionDetail?: (option: T) => string | null;
  /** Lets the person create into Masters and search them all, from the list itself. A hook: the same one for the
   * box's whole life. */
  masters?: Masters;
}) {
  useFieldName(name);
  const required = useRequired(name);
  const { field, fieldState } = useController({ name });
  const [picked, setPicked] = useState<T | null>(null);
  const [query, setQuery] = useState('');
  const found = useSearch(query);
  const error = fieldState.error?.message;
  // Only the id is kept in the form and the box only needs the name, so a new or searched record is just those two.
  const extra = masters(label, query.trim(), (record) => { setPicked(record as unknown as T); field.onChange(record.id); setQuery(''); });
  return (
    <div>
      <Picker required={required} label={label} {...(hint === undefined ? {} : { hint })} placeholder={placeholder} query={query} onQueryChange={setQuery} options={found.items}
        loading={found.isFetching} error={found.error} value={shownOption(picked, initial, field.value)} optionKey={(o) => o.id} optionLabel={optionLabel}
        {...(optionDetail === undefined ? {} : { optionDetail })}
        onChange={(option) => { setPicked(option); field.onChange(option.id); }} actions={extra.actions}
        fieldRef={field.ref} invalid={error} />
      {extra.dialog}
    </div>
  );
}

/** A document chosen by searching the server as the person types (RAD-257), never from "the latest 50": its number and
 * party, its date under them. The caller keeps the row picked, to act on it; it is no field of the form. */
export function DocPicker<T extends { id: string; businessDate: string }>({ useSearch, ...picker }: {
  label: string; hint: string; value: T | null; onChange: (row: T) => void; invalid?: string | undefined;
  useSearch: (query: string) => Found<T>; optionLabel: (row: T) => string;
}) {
  const [query, setQuery] = useState('');
  const found = useSearch(query);
  return <Picker {...picker} query={query} onQueryChange={setQuery} options={found.items} loading={found.isFetching} error={found.error}
    optionKey={(o) => o.id} optionDetail={(o) => formatDate(o.businessDate)} />;
}
