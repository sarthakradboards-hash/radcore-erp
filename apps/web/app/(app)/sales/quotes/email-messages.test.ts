import { emailQuote } from '@radcore/lib-sales/contract';
import { expect, test } from 'vitest';
import { EMAIL_MESSAGES } from './email-messages.ts';

// Every refusal the email can give is in the screen's words (RAD-222).
test('each refusal of emailing a quote is worded for the quote', () => {
  for (const code of emailQuote.errors ?? []) expect(EMAIL_MESSAGES[code], code).toBeDefined();
  expect(EMAIL_MESSAGES['wrong_status']).toBe('Only a sent quotation can be emailed.');
  expect(EMAIL_MESSAGES['no_email']).toContain('no email address');
  expect(EMAIL_MESSAGES['emailed_recently']).toContain('a few minutes ago');
});
