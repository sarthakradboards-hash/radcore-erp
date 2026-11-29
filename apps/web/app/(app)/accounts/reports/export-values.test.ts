import { trialBalanceExport } from '@radcore/lib-accounts/contract';
import { expect, it } from 'vitest';
import { ApiError } from '../../../../lib/api-client.ts';
import { DOWNLOAD_ERRORS, EXPORT_MESSAGES, failureText, refusalText } from './export-values.ts';

const refused = (code: string, message: string) => new ApiError(409, { code, message, issues: [], requestId: '' });

it('words exactly the refusals starting and downloading can answer with', () => {
  expect(Object.keys(EXPORT_MESSAGES).toSorted()).toEqual([...(trialBalanceExport.start.errors ?? []), ...DOWNLOAD_ERRORS].toSorted());
});

it('words each way a run fails differently', () => {
  expect(failureText('too_large')).not.toBe(failureText('failed'));
  expect(failureText(null)).toBe(failureText('failed'));
});

it('says its own words for a known refusal, the server’s for another, and a connection’s for no answer', () => {
  expect(refusalText(refused('export_in_progress', 'x'))).toBe(EXPORT_MESSAGES['export_in_progress']);
  expect(refusalText(refused('forbidden', 'You may not do that'))).toBe('You may not do that');
  expect(refusalText(new TypeError('fetch failed'))).toMatch(/connection/);
});
