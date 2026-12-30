import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { plain } from './plain.ts';

const said = (schema: z.ZodType, value: unknown) => schema.safeParse(value, { error: plain }).error?.issues[0]?.message;

describe('plain', () => {
  it('words a check that has no message, and leaves a schema’s own', () => {
    expect(said(z.string().min(1), '')).toBe('Fill this in');
    expect(said(z.array(z.string()).min(1), [])).toBe('Choose at least one');
    expect(said(z.enum(['a']), '')).toBe('Fill this in');
    expect(said(z.string().max(2), 'abc')).toBe('At most 2 characters');
    expect(said(z.string().min(1, 'Choose the order'), '')).toBe('Choose the order');
  });
});
