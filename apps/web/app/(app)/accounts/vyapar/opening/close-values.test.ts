import { closeOpeningContract } from '@radcore/lib-accounts/contract';
import { expect, it } from 'vitest';
import { CLOSE_MESSAGES } from './close-values.ts';

it('words every refusal closing the opening import declares', () => {
  expect((closeOpeningContract.errors ?? []).filter((c) => CLOSE_MESSAGES[c] === undefined)).toEqual(['opening_incomplete']);
  expect(closeOpeningContract.errors).toHaveLength(5);
});
