import { expect, it } from 'vitest';
import { ApiError } from '../../../lib/api-client.ts';
import { mayShare } from './send-invoice.tsx';

it('keeps Send through a server or connection error, and hides it only when the server refuses', () => {
  const failed = (error: unknown) => mayShare({ data: undefined, error, errorUpdatedAt: 1 });
  const answered = (code: string, status: number) => new ApiError(status, { code, message: code, issues: [] } as never);
  expect(failed(answered('internal', 500))).toBe(true);
  expect(failed(new TypeError('Failed to fetch'))).toBe(true);
  expect(failed(answered('not_found', 404))).toBe(false);
  expect(failed(answered('forbidden', 403))).toBe(false);
  // Read again after an error: no answer yet, the button stays. Never read: no button.
  expect(failed(null)).toBe(true);
  expect(mayShare({ data: undefined, error: null, errorUpdatedAt: 0 })).toBe(false);
  expect(mayShare({ data: { items: [] }, error: null, errorUpdatedAt: 0 })).toBe(true);
});
