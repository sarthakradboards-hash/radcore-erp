import type { Issue } from '@radcore/lib-common';

/** A field's form name for an issue path: ['lines', 0, 'qty'] is "lines.0.qty", as React Hook Form names it. */
const fieldName = (path: Issue['path']) => path.join('.');

/** Splits an error envelope's issues into those a mounted field can show and the rest, for the form's own alert. */
export function placeIssues(issues: readonly Issue[], mounted: ReadonlySet<string>) {
  const fields: { name: string; message: string }[] = [];
  const rest: string[] = [];
  for (const i of issues) {
    let name = fieldName(i.path);
    // One entry of a list the form holds as one field (lines.0.serials.2) is that field's problem.
    while (!mounted.has(name) && /\.\d+$/.test(name)) name = name.replace(/\.\d+$/, '');
    // A field shows its first problem; the next one appears once that is fixed.
    if (!mounted.has(name)) rest.push(i.message);
    else if (!fields.some((f) => f.name === name)) fields.push({ name, message: i.message });
  }
  return { fields, rest };
}

/** The form's own alert for a refused save. The screen's own words for the code (`own`) stand alone: they already
 * say it in the person's terms, and the server's issue text after them reads as noise (e2e on #145). Otherwise
 * what the server said, plus any issue no field shows. None for signed_out: the signed-out dialog says it and keeps
 * the typed values, and an alert here would outlive signing in again (RC-147). */
export function formAlert(code: string, own: string | undefined, said: string, rest: readonly string[]): string | null {
  if (code === 'signed_out') return null;
  if (own !== undefined) return own;
  // An issue that only repeats what the server said adds nothing (a refusal whose one issue sits on a field no form shows).
  const more = rest.filter((r) => r !== said);
  if (more.length === 0) return said;
  // The reasons a sale needs approval are each a sentence: one a line (.kit-form-alert keeps the breaks).
  return code === 'needs_override' ? `${said}:\n${more.join('\n')}` : `${said}: ${more.join('; ')}`;
}

/** The check's errors that no mounted field shows (a schema that requires a masked or missing field), as
 * "name: message", so the form can say why it won't save instead of doing nothing. */
export function unshownErrors(errors: object, mounted: ReadonlySet<string>, path: string[] = []): string[] {
  return Object.entries(errors).flatMap(([key, error]: [string, unknown]) => {
    if (error === null || typeof error !== 'object') return [];
    const name = [...path, key];
    if (!('message' in error) || typeof error.message !== 'string') return unshownErrors(error, mounted, name);
    // Once a list has had a row, React Hook Form files the list's own error under "root": it is said as the list's.
    return mounted.has(name.join('.')) ? [] : [`${(key === 'root' ? path : name).join('.')}: ${error.message}`];
  });
}

/** When every error no field shows is only something not chosen yet (an empty box, or a list's own rule), the schema's words
 * for them, to say alone: "Choose the order". Null when any is something else, which is a fault to report (RAD-277). */
export function notChosen(unshown: readonly string[], values: unknown): string | null {
  const said = unshown.map((u) => {
    const at = u.indexOf(': ');
    const value = u.slice(0, at).split('.').reduce<unknown>((v, key) => (v as Record<string, unknown> | undefined)?.[key], values);
    return value === '' || Array.isArray(value) ? u.slice(at + 2) : null;
  });
  return said.includes(null) ? null : [...new Set(said)].join('; ');
}

/** A copy of `values` without the fields at `names`, so a masked value is never validated or sent (ADR-001 §7a). */
export function omitFields<T>(values: T, names: Iterable<string>): T {
  let out: unknown = values;
  for (const name of names) out = omit(out, name.split('.'));
  return out as T;
}

function omit(value: unknown, [key, ...more]: string[]): unknown {
  if (key === undefined || value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return value;
  const copy: Record<string, unknown> = Array.isArray(value) ? [...value] as unknown as Record<string, unknown> : { ...value };
  if (more.length === 0) delete copy[key];
  else copy[key] = omit(copy[key], more);
  return copy;
}
