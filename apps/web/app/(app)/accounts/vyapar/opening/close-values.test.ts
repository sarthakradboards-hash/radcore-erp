import { closeOpeningContract } from '@radcore/lib-accounts/contract';
import { expect, it } from 'vitest';
import { CLOSE_MESSAGES } from './close-values.ts';

it('words every refusal closing the opening import declares', () => {
  for (const code of closeOpeningContract.errors ?? []) expect(CLOSE_MESSAGES[code], code).toBeTruthy();
  expect(closeOpeningContract.errors).toHaveLength(4);
});
