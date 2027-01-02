'use client';
// Every field has a visible <label> tied to its control, and its hint and error are read with it (M1-43, from M1-41).
import { useId, useLayoutEffect, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { isMasked } from '@radcore/lib-common';
import { useFormContext, type FieldError, type RegisterOptions } from 'react-hook-form';
import { t } from '../../../lib/i18n/index.ts';
import { Pii } from '../masked.tsx';
import { useFieldName, useRequired } from './form.tsx';

type Common = { name: string; label: string; hint?: ReactNode };

function useField(name: string, options?: RegisterOptions) {
  useFieldName(name);
  const required = useRequired(name);
  const { register, getFieldState, formState } = useFormContext();
  const id = useId();
  const error: FieldError | undefined = getFieldState(name, formState).error;
  return { id, error, required, control: register(name, options) };
}

function Frame({ id, label, hint, error, required, children }: { id: string; label: string; hint?: ReactNode; error?: FieldError | undefined; required: boolean; children: ReactNode }) {
  return (
    <div className="kit-field" data-required={required || undefined}>
      <label htmlFor={id}>{label}</label>
      {children}
      {hint !== undefined && <p id={`${id}-hint`} className="kit-field-hint">{hint}</p>}
      {error?.message !== undefined && <p id={`${id}-error`} className="kit-field-error">{error.message}</p>}
    </div>
  );
}

const described = (id: string, hint: unknown, error: FieldError | undefined) =>
  [hint !== undefined && `${id}-hint`, error?.message !== undefined && `${id}-error`].filter(Boolean).join(' ') || undefined;

type Native<T> = Omit<T, 'name' | 'id' | 'children' | 'value' | 'defaultValue' | 'onChange' | 'onBlur'>;

/** An amount typed or pasted as the screens write it ("₹ 1,00,000.50") without its commas. Only commas that group digits,
 * the Indian way or in threes, are taken out: "1,50" is left for the form to refuse, never read as 150 (RAD-278 D-093). */
export function plainAmount(typed: string): string {
  const bare = typed.replace(/^\s*₹?\s*|\s+$/g, '');
  return /^-?(\d{1,2}(,\d{2})*,\d{3}|\d{1,3}(,\d{3})+)(\.\d*)?$/.test(bare) ? bare.replaceAll(',', '') : bare;
}
const AMOUNT: RegisterOptions = { setValueAs: (v: unknown) => (typeof v === 'string' ? plainAmount(v) : v) };

/** A one-line field. Amounts and quantities stay strings: use inputMode="decimal", never type="number" (ADR-001 §7a). */
export function TextField({ name, label, hint, ...native }: Common & Native<InputHTMLAttributes<HTMLInputElement>>) {
  const { id, error, required, control } = useField(name, native.inputMode === 'decimal' ? AMOUNT : undefined);
  return (
    <Frame id={id} label={label} hint={hint} error={error} required={required}>
      <input id={id} aria-required={required || undefined} {...native} {...control} aria-invalid={error !== undefined} aria-describedby={described(id, hint, error)} />
    </Frame>
  );
}

export function TextAreaField({ name, label, hint, ...native }: Common & Native<TextareaHTMLAttributes<HTMLTextAreaElement>>) {
  const { id, error, required, control } = useField(name);
  return (
    <Frame id={id} label={label} hint={hint} error={error} required={required}>
      <textarea id={id} aria-required={required || undefined} rows={3} {...native} {...control} aria-invalid={error !== undefined} aria-describedby={described(id, hint, error)} />
    </Frame>
  );
}

/** One choice from a list too long for radio buttons (a category, a unit), as the browser's own select: keyboard,
 * screen reader and phone pickers all work as people expect. Picking one only fills the form (RC-148). A list to
 * search across the server uses the Picker instead. */
export function SelectField({ name, label, hint, options, placeholder, required: always }: Common & {
  /** Marked required where the schema can't say so: a box shown only when it is needed. */
  required?: boolean;
  options: readonly { value: string; label: string }[];
  /** Shown first while nothing is chosen, as an option with the empty value. */
  placeholder?: string;
}) {
  const { id, error, required: bySchema, control } = useField(name);
  const required = always === true || bySchema;
  const { getValues } = useFormContext();
  // A select drops a value it has no option for yet, and the form never gives it again: once the option is drawn (a list
  // that arrived after the value), show it.
  useLayoutEffect(() => {
    const select = document.getElementById(id) as HTMLSelectElement | null;
    const value: unknown = getValues(name);
    if (select !== null && typeof value === 'string' && options.some((o) => o.value === value) && select.value !== value) select.value = value;
  });
  return (
    <Frame id={id} label={label} hint={hint} error={error} required={required}>
      <select id={id} aria-required={required || undefined} {...control} aria-invalid={error !== undefined} aria-describedby={described(id, hint, error)}>
        {placeholder === undefined ? null : <option value="">{placeholder}</option>}
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </Frame>
  );
}

/** A yes-or-no, as one checkbox with its label beside it. Its value is a boolean. */
export function CheckboxField({ name, label, hint }: Common) {
  const { id, error, control } = useField(name);
  return (
    <div className="kit-field kit-check">
      <span className="kit-check-row">
        <input id={id} type="checkbox" {...control} aria-invalid={error !== undefined} aria-describedby={described(id, hint, error)} />
        <label htmlFor={id}>{label}</label>
      </span>
      {hint !== undefined && <p id={`${id}-hint`} className="kit-field-hint">{hint}</p>}
      {error?.message !== undefined && <p id={`${id}-error`} className="kit-field-error">{error.message}</p>}
    </div>
  );
}

/** Any of a short, fixed list, as checkboxes in one labelled group (a party's kinds): the value is the array of the
 * chosen values, in the list's order of ticking. Ticking only fills the form, which acts on Submit (RC-148). */
export function CheckboxesField({ name, label, hint, options }: Common & {
  options: readonly { value: string; label: string }[];
}) {
  const { id, error, required, control } = useField(name);
  return (
    <fieldset data-required={required || undefined} className="kit-field kit-radios" aria-describedby={[required ? `${id}-required` : undefined, described(id, hint, error)].filter(Boolean).join(' ') || undefined} aria-invalid={error !== undefined}>
      <legend>{label}</legend>
      {/* A group of boxes takes no aria-required, so its description says it (hidden text is still read as one). */}
      {required && <span id={`${id}-required`} hidden>{t('kit.form.required')}</span>}
      {hint !== undefined && <p id={`${id}-hint`} className="kit-field-hint">{hint}</p>}
      {options.map((o) => (
        <label key={o.value} className="kit-radio">
          <input type="checkbox" value={o.value} {...control} />
          <span>{o.label}</span>
        </label>
      ))}
      {error?.message !== undefined && <p id={`${id}-error`} className="kit-field-error">{error.message}</p>}
    </fieldset>
  );
}

/** One choice from a short, fixed list, as radio buttons: picking one only fills the form, which acts on Submit
 * (RC-148). A long or searched list uses the Picker instead. `disabled` options are the server's (a role you may
 * not grant), shown so the person sees why. */
export function RadioField({ name, label, hint, options }: Common & {
  options: readonly { value: string; label: string; detail?: ReactNode; disabled?: boolean }[];
}) {
  const { id, error, required, control } = useField(name);
  return (
    <fieldset data-required={required || undefined} className="kit-field kit-radios" aria-describedby={[required ? `${id}-required` : undefined, described(id, hint, error)].filter(Boolean).join(' ') || undefined}
      aria-invalid={error !== undefined}>
      <legend>{label}</legend>
      {/* A group of boxes takes no aria-required, so its description says it (hidden text is still read as one). */}
      {required && <span id={`${id}-required`} hidden>{t('kit.form.required')}</span>}
      {hint !== undefined && <p id={`${id}-hint`} className="kit-field-hint">{hint}</p>}
      {options.map((o) => (
        <label key={o.value} className="kit-radio">
          <input type="radio" value={o.value} disabled={o.disabled} {...control} />
          <span>{o.label}{o.detail === undefined ? null : <span className="kit-field-hint">{o.detail}</span>}</span>
        </label>
      ))}
      {error?.message !== undefined && <p id={`${id}-error`} className="kit-field-error">{error.message}</p>}
    </fieldset>
  );
}

/** A value shown read-only and never sent back: a pii() value, which the server may have masked for this person
 * (`{ masked }` on the wire, RAD-40). The form leaves it out before checking and submitting, and edit contracts leave
 * out-of-body fields alone (§7a). It's text, not an input, so a screen reader never voices the bullets: it hears
 * "Hidden" or "Hidden, ends 3210" (Pii). A value this person may see shows as it is (the auditor on #164). */
export function MaskedField({ name, label, hint }: Common) {
  useFieldName(name, 'masked');
  const id = useId();
  const value: unknown = useFormContext().getValues(name);
  return (
    <div className="kit-field" role="group" aria-labelledby={`${id}-label`}
      {...(hint === undefined ? {} : { 'aria-describedby': `${id}-hint` })}>
      <span id={`${id}-label`} className="kit-field-label">{label}</span>
      {hint !== undefined && <p id={`${id}-hint`} className="kit-field-hint">{hint}</p>}
      <p className="kit-field-value"><Pii value={isMasked(value) || typeof value === 'string' ? value : ''} /></p>
    </div>
  );
}
