// A setting as a library declares it (M1-30, RAD-132, ADR-001 §8c): its key, schema and default (settings.ts), and what
// the settings screen shows of it: a label, a description, the input it offers, and a check a schema can't make.
import type { z } from 'zod';
import type { Ctx } from './ctx.ts';
import { checkSetting, type StoredSetting } from './settings.ts';

/** What the settings screen offers for a setting (ADR-001 §8c); `reference` picks one record, such as a price list. */
export type SettingInput =
  | Readonly<{ kind: 'money' | 'percent' | 'integer' | 'text' | 'yes_no' }>
  | Readonly<{ kind: 'choice'; choices: readonly Readonly<{ value: string; label: string }>[] }>
  | Readonly<{ kind: 'reference'; record: string }>;

/** `check`, run on a change, is what a schema can't check (a price list that's active): the refusal, or null. */
export type SettingMeta<T> = Readonly<{
  label: string;
  description: string;
  input: SettingInput;
  check?(ctx: Ctx, value: T): Promise<string | null>;
}>;

export type SettingDef<T> = StoredSetting<T> & SettingMeta<T>;

// Every setting declared in this process, by key: the tools test checks apps/api composes each one (ADR-001 §8c).
const declared = new Set<string>();

export function defineSetting<T>(key: string, schema: z.ZodType<T>, fallback: T, meta: SettingMeta<T>): SettingDef<T> {
  checkSetting(key, schema, fallback);
  if (meta.label.trim() === '' || meta.description.trim() === '') throw new TypeError(`Setting ${key} needs a label and a description`);
  const def: SettingDef<T> = Object.freeze({ key, schema, fallback, ...meta });
  declared.add(key);
  return def;
}

/** The keys of every setting declared so far in this process (for the composition test). */
export const declaredSettingKeys = (): readonly string[] => [...declared].toSorted();
