// SCRATCH, never merged: pictures of the audit trail for RAD-277, with made-up data.
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });
const u = randomUUID().slice(0, 4).toUpperCase();

test.beforeAll(async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  const origin = `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}`;
  const send = async (method: 'post' | 'put' | 'patch', path: string, data: unknown) => {
    const res = await admin.request[method](`/api${path}`, { data, headers: { 'idempotency-key': randomUUID(), origin } });
    expect(res.status(), `${method} ${path}: ${await res.text()}`).toBe(200);
    return (await res.json()) as { id: string };
  };
  await send('put', '/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'Sample', note: null, reason: 'Sample rate' });
  const { id: categoryId } = await send('post', '/item-categories', { name: `Goods ${u}` });
  const { id } = await send('post', '/items', { sku: `CH-${u}`, name: `Charger ${u}`, categoryId, hsn: '9503', unit: 'NOS', barcode: null,
    serialised: false, hasChassis: false, purchasePrice: '1250.50' });
  await send('patch', `/items/${id}`, { purchasePrice: '1300' });
  await send('post', '/parties', { name: `Asha Traders ${u}`, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27',
    phone: null, email: null, addressLine1: '12 Sample Road', addressLine2: null, city: 'Pune', pincode: '411001' });
  await admin.close();
});

for (const [width, height, scheme] of [[1366, 768, 'light'], [320, 640, 'light'], [1366, 768, 'dark']] as const) {
  test(`audit ${width} ${scheme}`, async ({ page }) => {
    await page.addInitScript((theme) => localStorage.setItem('radcore-theme', theme), scheme);
    const name = scheme === 'dark' ? `${width}-dark` : `${width}`;
    await page.setViewportSize({ width, height });
    await page.goto('/admin/audit');
    await expect(page.getByRole('row').filter({ hasText: 'Item' }).first()).toBeVisible();
    await page.screenshot({ path: `shots/audit-changes-${name}.png` });
    await page.getByRole('row').filter({ hasText: 'Item' }).first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: `shots/audit-rows-${name}.png` });
    if (width === 320) {
      await page.evaluate(() => scrollTo(0, 0));
      await page.getByRole('button', { name: 'Filters', exact: true }).click();
      await page.screenshot({ path: `shots/audit-filters-${name}.png` });
    }
    await page.getByRole('tab', { name: 'Security events' }).click();
    await expect(page.getByRole('row').nth(1)).toBeVisible();
    await page.screenshot({ path: `shots/audit-security-${name}.png` });
  });
}
