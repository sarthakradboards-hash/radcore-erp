import { getGstr1File } from '@radcore/lib-gst/contract';
import { expect, it } from 'vitest';
import { FILE_MESSAGES, problemLines } from './portal-file-values.ts';

it('words exactly the refusals the file can answer with', () => {
  expect(Object.keys(FILE_MESSAGES).toSorted()).toEqual([...(getGstr1File.errors ?? [])].toSorted());
});

it('names every problem, each under what is wrong', () => {
  const issues = [{ code: 'state_code', message: 'Place of supply 96 isn’t a state code' }, { code: 'uqc_unknown', message: 'HSN 8711’s unit EA' }];
  expect(problemLines({ code: 'state_code', message: 'first', issues })).toEqual([
    `${FILE_MESSAGES['state_code']}: ${issues[0]?.message}`, `${FILE_MESSAGES['uqc_unknown']}: ${issues[1]?.message}`]);
});

it('words a refusal that lists no problems, and keeps the server’s words for an unknown one', () => {
  expect(problemLines({ code: 'company_profile_incomplete', message: 'x', issues: [] })).toEqual([FILE_MESSAGES['company_profile_incomplete']]);
  expect(problemLines({ code: 'server_error', message: 'Something went wrong.', issues: [] })).toEqual(['Something went wrong.']);
});
