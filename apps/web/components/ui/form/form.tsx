'use client';
// The one form (M1-43, RC-187): React Hook Form, checked with the contract's own zod schema, so the form and the API
// refuse the same things (RC-186). A refused save puts each issue of the error envelope on its field (ADR-001 §7a).
// The Idempotency-Key belongs to the caller's mutation (lib/api/query.ts useApiMutation), which keeps it across retries.
import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { createContext, useContext, useEffect, useId, useRef, useState, useSyncExternalStore, useTransition, type BaseSyntheticEvent, type ReactNode } from 'react';
import { FormProvider, useForm, useFormContext, type DefaultValues, type FieldErrors, type FieldValues } from 'react-hook-form';
import type { z } from 'zod';
import type { Issue } from '@radcore/lib-common';
import { ApiError } from '../../../lib/api-client.ts';
import { onSavedWrite, savedWrites } from '../../../lib/api/query.ts';
import { announce } from '../live-region.tsx';
import { formAlert, notChosen, omitFields, placeIssues, unshownErrors } from './issues.ts';
import { enterLeavesDate, halfDates } from './whole-date.ts';
import './form.css';
import { t } from '../../../lib/i18n/index.ts';
import { useLeaveGuard } from './leave-guard.ts';
import { plain } from './plain.ts';

type Names = { mounted: Set<string>; masked: Set<string>; required: ReadonlySet<string> };
const NamesContext = createContext<Names | null>(null);
const noSubscribe = () => () => {};

/** Tells the form a field is on screen (so a server issue for it lands there) or masked (so it is never sent). */
export function useFieldName(name: string, kind: 'mounted' | 'masked' = 'mounted') {
  const names = useContext(NamesContext);
  if (names === null) throw new Error(`The field "${name}" must be inside a <Form>`);
  useEffect(() => {
    names[kind].add(name);
    return () => { names[kind].delete(name); };
  }, [names, kind, name]);
}

/** The fields the contract refuses when left as an untouched box would send them: the ones marked with a star (RAD-277).
 * Top-level names only, so a box inside a line of a list carries none. */
export function requiredNames(schema: z.ZodType, defaults: object): ReadonlySet<string> {
  const empty = Object.fromEntries(Object.entries(defaults).map(([key, v]) => [key, Array.isArray(v) ? [] : typeof v === 'boolean' ? false : '']));
  return new Set((schema.safeParse(empty).error?.issues ?? []).map((i) => i.path.join('.')));
}

export function useRequired(name: string): boolean {
  return useContext(NamesContext)?.required.has(name) ?? false;
}

/** A box the kit doesn't draw (a list of tick boxes, a file box): spread `invalid` on its control and show `error`, so a
 * refused save lands the cursor on it and the control names its message (RAD-242). */
export function useBoxError(name: string) {
  useFieldName(name);
  const { getFieldState, formState } = useFormContext();
  const id = useId();
  const message = getFieldState(name, formState).error?.message;
  return message === undefined ? { message, invalid: undefined, error: null }
    : { message, invalid: { 'aria-invalid': true, 'aria-describedby': id } as const, error: <p id={id} className="kit-field-error">{message}</p> };
}

const OFFLINE = t('kit.form.offline');
const UNSHOWN = t('kit.form.unshown');
// Codes whose message the form words itself. The mutation (RAD-52) has already renewed the key and refreshed lists.
const SAID: Partial<Record<string, string>> = {
  idempotency_mismatch: t('kit.form.alreadySaved'),
};

type FormProps<I extends FieldValues, O extends FieldValues> = {
  /** The contract's input schema, or a part of it (`contract.input.pick(...)`). A masked field is never sent, so
   * leave it out (`.omit(...)`) or make it `.optional()`; a schema that requires one cannot save (the alert says so). */
  schema: z.ZodType<O, I>;
  defaultValues: DefaultValues<I>;
  /** Sends the save, usually `useApiMutation(contract).submit`. Throwing an ApiError puts its issues on the fields.
   * Resolving `false` says nothing was saved (it only asked to confirm, or moved a step), so leaving still asks. */
  onSubmit: (values: O) => Promise<unknown>;
  /** Said to screen readers once the save succeeds, or false to say nothing. */
  saved?: string | false;
  /** The screen's wording for a contract's error codes (`own_account`: "You can't change your own account here"). */
  messages?: Partial<Record<string, string>>;
  /** The form's accessible name, usually the id of its heading. */
  'aria-labelledby'?: string;
  /** Puts a refusal's issue paths where this form's fields are named, when the two differ (a form that mixes two kinds of rows
   * in one array, whose server counts them apart): called with the issues and the form's values as typed. */
  mapIssues?: (issues: readonly Issue[], values: I) => readonly Issue[];
  /** A filter or a lookup: nothing typed there is lost by leaving, so it doesn't ask. */
  filter?: boolean;
  /** An action meant to be asked again with the same values (a check, a catch up), so a second press isn't held. */
  repeats?: boolean;
  children: ReactNode;
};

export function Form<I extends FieldValues, O extends FieldValues>(
  { schema, defaultValues, onSubmit, saved = t('kit.form.saved'), messages, mapIssues, filter = false, repeats = false, children, ...aria }: FormProps<I, O>,
) {
  const [names] = useState<Names>(() => ({ mounted: new Set(), masked: new Set(), required: requiredNames(schema, defaultValues) }));
  const check = zodResolver(schema, { error: plain });
  const element = useRef<HTMLFormElement>(null);
  const form = useForm<I, unknown, O>({
    defaultValues,
    shouldFocusError: false,
    // Masked fields are left out before the check, so they are neither validated nor sent.
    resolver: async (values, context, options) => {
      const sent = omitFields(values, names.masked);
      const result = await check(sent, context, options);
      // A half-typed date reaches the schema as empty, so it is refused here, whatever the schema said of it.
      const half = halfDates(element.current).map((box) =>
        [box.name, { type: 'date', message: t(box.type === 'month' ? 'kit.form.partialMonth'
          : box.type === 'datetime-local' ? 'kit.form.partialDateTime' : 'kit.form.partialDate') }] as const);
      if (half.length > 0) return { values: {}, errors: { ...result.errors, ...Object.fromEntries(half) } as FieldErrors<I> };
      const unshown = unshownErrors(result.errors, names.mounted);
      if (unshown.length === 0) return result;
      // No field on screen can show these, so without the alert the save would silently do nothing.
      // Something not chosen yet is said in the schema's words; anything else is a fault of the screen.
      const plain = notChosen(unshown, sent);
      // Field names are for whoever repairs the screen, not for the person on it.
      if (plain === null) console.warn(`Form errors with no field on screen: ${unshown.join('; ')}`);
      // The cast: TypeScript can't see that `root` is a FieldErrors key while I is generic.
      const errors = { ...result.errors,
        root: { server: plain === null ? { type: 'check', message: UNSHOWN } : { type: 'missing', message: plain } } } as FieldErrors<I>;
      return { values: {}, errors };
    },
  });

  const guard = useLeaveGuard(form.formState.isDirty, form.getValues, !filter);

  // Bumped by each refused save, so the first invalid control in page order gets the cursor once its error is drawn (React Hook
  // Form's own focus goes to the first field registered, which isn't the first on the page once a row is added above).
  // `unchosen`: the refusal was for something not chosen, so with no box at fault the cursor goes to the chooser.
  const [refused, setRefused] = useState<{ unchosen: boolean } | null>(null);
  useEffect(() => {
    if (refused === null) return;
    // After the fields have redrawn with their errors: they follow the form's state on their own, a render later.
    const id = setTimeout(() => {
      const bad = element.current?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?? (refused.unchosen ? element.current?.querySelector<HTMLElement>('[cmdk-input]') : null);
      const box = bad?.matches('input,select,textarea,button') ? bad : bad?.querySelector<HTMLElement>('input,select,textarea');
      box?.focus({ preventScroll: true });
      // Not focus()'s own scroll: WebKit leaves a picker's box under the sticky header, and this keeps the html's scroll-padding.
      box?.scrollIntoView({ block: 'nearest' });
    });
    return () => clearTimeout(id);
  }, [refused]);

  // What is on screen has been saved (RAD-277): the old page's Save still works until the next one appears, and the key is
  // new by then, so a second press would save it all again. Any change to a box, a reset included, is something new.
  const spent = useRef(false);
  useEffect(() => form.subscribe({ formState: { values: true }, callback: () => { spent.current = false; } }), [form]);

  // True from a write that succeeded until the page it moves to is up: a transition stays open while an async action
  // runs, and the router's move joins it. A form that stays where it is (a dialog, the next entry) is free as soon as
  // the save ends. Not opened before the write: React holds every other transition, menu links included, while it is open.
  const [leaving, startLeaving] = useTransition();

  // Wrapped, not handleSubmit's own result: a ref may be read in a handler, not in a function made during render.
  const submit = (event: BaseSyntheticEvent) => form.handleSubmit(async (values) => {
    if (leaving || (spent.current && !repeats)) {
      form.setError('root.server', { type: 'saved', message: t('kit.form.alreadySaved') });
      return;
    }
    const written = savedWrites();
    let running: unknown;
    const unheard = onSavedWrite(() => {
      unheard();
      startLeaving(async () => { await Promise.resolve(running).catch(() => undefined); });
    });
    const refusedSave = guard.saving(form.getValues());
    try {
      running = onSubmit(values);
      // Nothing was saved (it asked to confirm, or moved a step): the form is neither spent nor taken as clean.
      if ((await running) === false) { refusedSave(); return; }
    } catch (e) {
      refusedSave();
      if (!(e instanceof ApiError)) {
        form.setError('root.server', { type: 'offline', message: OFFLINE });
        return;
      }
      const { fields, rest } = placeIssues(mapIssues === undefined ? e.envelope.issues : mapIssues(e.envelope.issues, form.getValues()), names.mounted);
      fields.forEach(({ name, message }) =>
        form.setError(name as never, { type: 'server', message }));
      const message = formAlert(e.code, messages?.[e.code], SAID[e.code] ?? e.envelope.message, rest);
      if (message !== null) form.setError('root.server', { type: e.code, message });
      setRefused({ unchosen: false });
      return;
    } finally {
      unheard();
    }
    spent.current = savedWrites() !== written;
    if (saved !== false) announce(saved);
  }, (errors) => {
    setRefused({ unchosen: errors.root?.['server']?.type === 'missing' });
  })(event);

  // False only in the server's HTML and while it hydrates (a form first drawn in the browser starts ready, so its
  // focus is as before). Until then the controls are disabled: React Hook Form writes the defaults over them as it
  // takes over, so an early pick would be lost, and sent as the default (it can't tell a select was touched).
  const ready = useSyncExternalStore(noSubscribe, () => true, () => false);

  // One save at a time: a press, Enter or requestSubmit while one is in flight is ignored.
  const sending = useRef(false);

  return (
    <FormProvider {...form}>
      <NamesContext.Provider value={names}>
        <form ref={element} className={filter ? 'kit-form kit-filter' : 'kit-form'} noValidate onPointerDownCapture={guard.acted} onKeyDownCapture={guard.acted} onInputCapture={guard.acted}
          onKeyDown={enterLeavesDate} onSubmit={(event) => {
          event.preventDefault();
          // A form in a dialog opened from a form (a picker's "Create and edit…") is its React child, portal or not.
          event.stopPropagation();
          if (sending.current) return;
          sending.current = true;
          void submit(event).finally(() => { sending.current = false; });
        }} {...aria}>
          <FormAlert />
          <fieldset className="kit-form-controls" disabled={!ready}>{children}</fieldset>
        </form>
      </NamesContext.Provider>
    </FormProvider>
  );
}

/** The form-level problem: what the server said, and any issue no field on screen can show. */
function FormAlert() {
  const { formState: { errors } } = useFormContext();
  const problem = errors.root?.['server'];
  const alert = useRef<HTMLParagraphElement>(null);
  // Save can be far below (a long form, the save bar), so a new reason is brought on screen (RAD-252). Unless a box is at
  // fault: that one gets the cursor and is shown instead. `problem` is a new object on every refusal, same words or not.
  // Its top goes under the top bar (`start`): `nearest` would line up its bottom, pushing a tall one under the bar at 400% zoom.
  useEffect(() => {
    if (problem === undefined) return;
    // After the boxes have redrawn with their errors.
    const id = setTimeout(() => {
      if (alert.current?.closest('form')?.querySelector('[aria-invalid="true"]') === null) alert.current.scrollIntoView({ block: 'start' });
    });
    return () => clearTimeout(id);
  }, [problem]);
  // Always in the page, so screen readers announce the text when it appears.
  return <p ref={alert} role="alert" className="kit-form-alert">{problem?.message}</p>;
}

/** Keeps a focused field clear of what is held at the foot of the screen: not every browser does it for Tab by itself. */
function useTabClear() {
  useEffect(() => {
    const clear = (e: KeyboardEvent) => { if (e.key === 'Tab') document.activeElement?.scrollIntoView({ block: 'nearest' }); };
    document.addEventListener('keyup', clear);
    return () => document.removeEventListener('keyup', clear);
  }, []);
}

/** The read a button acts on: the document picked ('' for none) and its `useApiQuery`. */
type PickedRead = { picked: string; query: { data: unknown; isError: boolean; errorUpdatedAt: number; refetch: () => unknown } };

/** A button that isn't the save (adds a picked document's lines, goes to the next step): on even when something is still
 * missing, and it says what when pressed (RAD-277). Pressed while the picked document is still being read, it acts once
 * the answer is in, unless another is picked first. */
export function ActButton({ children, missing, read, primary = false, onClick }: { children: ReactNode; missing: string | undefined; read?: PickedRead; primary?: boolean; onClick: () => void }) {
  const [pressed, setPressed] = useState(false);
  // The document pressed for before it had arrived, and the read's failures so far: only a new one drops the press.
  const [wanted, setWanted] = useState<{ id: string; failedAt: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  // Gone once nothing is missing, so it isn't said again unasked.
  if (pressed && missing === undefined) setPressed(false);
  const picked = read?.picked ?? '';
  const ready = read === undefined || read.query.data !== undefined;
  const failed = picked !== '' && !ready && read?.query.isError === true;
  const failedAt = read?.query.errorUpdatedAt ?? 0;
  if (wanted !== null && (wanted.id !== picked || wanted.failedAt !== failedAt)) setWanted(null);
  // The press already carried out. A ref, so the effect below sets no state: it runs after the render that brought the
  // answer, when `onClick` and `missing` are the ones that know it.
  const done = useRef<typeof wanted>(null);
  useEffect(() => {
    if (wanted === null || wanted === done.current || wanted.id !== picked || !ready) return;
    done.current = wanted;
    // With something still missing from the answer, the screen already says what (no job-work lines to bill).
    if (missing === undefined) onClick();
  });
  return (
    <>
      <button ref={button} type="button" className={primary ? 'kit-button kit-button-primary' : 'kit-button'}
        onClick={() => { if (picked !== '' && !ready) setWanted({ id: picked, failedAt }); else if (missing === undefined) onClick(); else setPressed(true); }}>{children}</button>
      {pressed && missing !== undefined ? <p role="alert" className="kit-form-alert">{missing}</p> : null}
      {wanted !== null && !ready && !failed ? <p role="status">{t('loading')}</p> : null}
      {failed ? (
        <>
          <p role="alert" className="kit-form-alert">{t('kit.act.failed')}</p>
          <button type="button" className="kit-button" onClick={() => {
            // This button leaves while the read runs: the cursor goes to the one it stands for, which then acts on the answer.
            button.current?.focus();
            setWanted({ id: picked, failedAt });
            void read?.query.refetch();
          }}>{t('kit.table.retry')}</button>
        </>
      ) : null}
    </>
  );
}

/** The submit button. While the save is in flight it's marked aria-disabled, not disabled, which would drop its focus
 * to the body (e2e-2 on #494); the form ignores a second press. `disabled` is the screen's: busy, not ready. `missing` is what
 * is still needed before there is anything to send: the button stays on and says it when pressed (RAD-277). */
export function SubmitButton({ children, disabled = false, missing, cancel }: { children: ReactNode; disabled?: boolean; missing?: string | undefined;
  /** Where Cancel goes on a page that makes something new at another address than …/new. */
  cancel?: string | undefined }) {
  const { formState: { isSubmitting } } = useFormContext();
  const [pressed, setPressed] = useState(false);
  if (pressed && missing === undefined) setPressed(false);
  useTabClear();
  // A page that makes something new (…/new) goes back to its list by Cancel, left of the save; a dialog has its own.
  const path = usePathname();
  const back = cancel ?? (path?.endsWith('/new') ? path.slice(0, -'/new'.length) : undefined);
  return (
    <div className="kit-form-foot">
      {pressed && missing !== undefined ? <p role="alert" className="kit-form-alert">{missing}</p> : null}
      {back === undefined ? null : <Link className="kit-button kit-form-cancel" href={back}>{t('kit.cancel')}</Link>}
      <button type="submit" className="kit-button kit-button-primary" disabled={disabled} aria-disabled={isSubmitting || undefined}
        aria-busy={isSubmitting} onClick={(e) => { if (missing !== undefined) { e.preventDefault(); setPressed(true); } }}>
        {children}
      </button>
    </div>
  );
}

/** Holds a form's save (or next-step) button at the foot of the screen (RAD-250). */
export function SaveBar({ children }: { children: ReactNode }) {
  useTabClear();
  return <div className="kit-save-bar" onMouseDown={(e) => { if (e.target === e.currentTarget) e.preventDefault(); }}>{children}</div>;
}
