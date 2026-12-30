// RAD-277: a server-made download is saved as a file, under its own name, in all three engines. A CSV sent as text/csv
// was shown as a page of text by WebKit in these tests, though sent as an attachment.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test } from './fixtures.ts';
import { stateFor, withDb } from './people.ts';

test.use({ storageState: stateFor('admin') });
const BUCKET = `http://127.0.0.1:${process.env['E2E_S3_PORT'] ?? 8333}/radcore-files`;

test('an export and an attached PDF are saved, each with its name and ending', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/workshop/register');
  await page.getByRole('button', { name: 'Export as CSV' }).click();
  await expect(page.getByText('The file is ready.')).toBeVisible({ timeout: 60_000 });
  let saved = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download the CSV file' }).click();
  expect((await saved).suggestedFilename()).toBe('service.job-register.csv');
  expect(readFileSync(await (await saved).path(), 'utf8')).toContain('Service No,Stage,Customer,Model');

  // An attached file takes the same kind of link. The page followed here is the one the download buttons follow.
  const [id, key] = [randomUUID(), `expense_bill/${randomUUID()}`];
  await withDb((db) => db.query(`insert into radcore.files (id, kind, store_key, filename, content_type, size, status)
    values ($1, 'expense_bill', $2, 'bill.pdf', 'application/pdf', 12, 'ready')`, [id, key]));
  expect((await page.request.put(`${BUCKET}/${key}`, { headers: { 'content-type': 'application/pdf' }, data: '%PDF-1.4 e2e' })).ok()).toBe(true);
  const link = await page.request.post(`/api/files/expense-bill/${id}/download`, { headers: { 'idempotency-key': randomUUID(), origin: new URL(page.url()).origin } });
  expect(link.status(), await link.text()).toBe(200);
  saved = page.waitForEvent('download');
  await page.evaluate((url) => window.location.assign(url), ((await link.json()) as { url: string }).url);
  expect((await saved).suggestedFilename()).toBe('bill.pdf');
});
