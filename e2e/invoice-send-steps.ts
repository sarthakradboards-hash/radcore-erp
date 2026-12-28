// invoices:share over one's own invoices only (RAD-246): no Send on someone else's invoice, though they may read it.
import type { Browser } from '@playwright/test';
import { expect } from './fixtures.ts';
import { apiSignIn, seedOwnScope, seedPerson, seedRole } from './people.ts';

const SENDER = 'own_invoice_sender';

export async function noSendOnAnothersInvoice(browser: Browser, baseURL: string, posted: string) {
  await seedRole(SENDER, 'E2E sends own invoices', ['session:read', 'sales:read', 'invoices:share']);
  await seedOwnScope(SENDER, 'invoices:share');
  const person = await apiSignIn(baseURL, (await seedPerson(SENDER)).email);
  const theirs = await browser.newContext({ storageState: await person.storageState(), baseURL });
  try {
    const view = await theirs.newPage();
    const refused = view.waitForResponse((r) => r.url().endsWith('/links'));
    await view.goto(posted);
    expect((await refused).status()).toBe(404);
    await expect(view.getByRole('heading', { level: 1 })).toContainText('Invoice');
    await expect(view.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0);
  } finally {
    await theirs.close();
    await person.dispose();
  }
}
