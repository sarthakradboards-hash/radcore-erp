import { describe, expect, it } from 'vitest';
import { nextCode } from './employees.ts';

describe('the next employee code', () => {
  it('adds one to the highest of the usual shape, keeping prefix and zeros', () => {
    expect(nextCode(['EMP-001', 'EMP-009', 'emp-004', 'TEMP-900', 'owner'])).toBe('EMP-010');
    expect(nextCode(['099'])).toBe('100');
    expect(nextCode(['RB-S9', 'RB-S8'])).toBe('RB-S10');
  });
  it('offers nothing with no code or no usual shape', () => {
    expect(nextCode([])).toBeNull();
    expect(nextCode(['owner', 'E2E-3FA9B', 'A-B'])).toBeNull();
    expect(nextCode([`A-${'9'.repeat(18)}`])).toBeNull();
  });
});
