// The refusals of emailing a quote (RAD-222) in the quote's words.
import { t } from '../../../../lib/i18n/index.ts';
import { SALES_MESSAGES } from '../shared.tsx';

export const EMAIL_MESSAGES: Partial<Record<string, string>> = {
  ...SALES_MESSAGES,
  wrong_status: t('sales.quote.email.err.wrong_status'),
  no_email: t('sales.quote.email.err.no_email'),
  no_mail_account: t('sales.quote.email.err.no_mail_account'),
  emailed_recently: t('sales.quote.email.err.emailed_recently'),
};
