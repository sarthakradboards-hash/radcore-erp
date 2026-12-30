import { describe, expect, it } from 'vitest';
import { ApiError } from '../api-client.ts';
import { readFailure } from './read-failure.ts';

const answered = (status: number, code: 'forbidden' | 'internal', message: string) =>
  readFailure(new ApiError(status, { code, message, issues: [], requestId: '' }));

describe('readFailure', () => {
  it('tells a refusal from a dropped connection and from a server that could not answer', () => {
    expect(answered(403, 'forbidden', 'Not allowed')).toMatchObject({ refused: true, words: 'You can’t see this. Ask an admin if you need to.' });
    expect(readFailure(new TypeError('Failed to fetch'))).toMatchObject({ refused: false, unreached: true,
      words: 'RadCore could not be reached. Check the connection, then try again.' });
    expect(answered(500, 'internal', 'boom')).toMatchObject({ refused: false, unreached: false,
      words: 'RadCore could not answer. Try again, and if it keeps happening, tell your admin.' });
  });
});
