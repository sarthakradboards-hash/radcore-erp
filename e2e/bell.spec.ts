// The notifications bell with unread items: its accessible name holds the words and the count a person sees (WCAG 2.5.3), so axe's
// label-content-name-mismatch stays quiet. A repeat enquiry on someone's lead is what notifies them (RC-142).
import { randomInt, randomUUID } from 'node:crypto';
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('sales') });

test('with an unread notification the bell is named by what it shows, and the page passes axe', async ({ page, browser, baseURL }) => {
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
  const phone = `9${String(randomInt(100_000_000, 999_999_999))}`;
  const capture = (r: import('@playwright/test').APIRequestContext) => r.post('/api/leads', { headers: { 'idempotency-key': randomUUID(), origin }, data: { phone, source: 'manual' } });
  // The sales person takes the lead; the admin's enquiry on the same number then tells them.
  expect((await capture(page.request)).status()).toBe(200);
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  try {
    expect((await capture(admin.request)).status()).toBe(200);
  } finally {
    await admin.close();
  }
  await page.goto('/crm/leads');
  await expect(page.getByRole('button', { name: /^Notifications \d+ unread$/ })).toBeVisible();
  await expectAccessible(page);
});
