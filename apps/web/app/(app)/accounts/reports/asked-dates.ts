// A report's dates as its address asks for them (RAD-169).
import type { z } from 'zod';

/** The dates in the address when the report takes them all, else `fallback`: a half or bad address shows no error. */
export function askedDates<T extends Record<string, string>>(
  schema: z.ZodType<T>, params: { get: (name: string) => string | null }, fallback: T,
): T {
  const read = schema.safeParse(Object.fromEntries(Object.keys(fallback).map((k) => [k, params.get(k)])));
  return read.success ? read.data : fallback;
}
