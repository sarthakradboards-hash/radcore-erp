// RAD-277: Review on Approvals shows the lines being approved, with each reason at its line. An approver without cost:read
// sees that a line is below cost, never the cost.
import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, changePerson, seedPerson, seedRole } from './people.ts';
import { openYearFor } from './seed-stock.ts';

const R = randomUUID().slice(0, 6).toUpperCase();
const COST = '777.77';
const today = indiaDate(new Date());

async function send<T>(api: APIRequestContext, path: string, data: unknown): Promise<T> {
  const res = await api.post(`/api${path}`, { data, headers: { 'idempotency-key': randomUUID() } });
  expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
  return (await res.json()) as T;
}

test('an override shows its lines and reasons at 320 px, and no cost to a person without cost:read', async ({ page, baseURL }) => {
  await openYearFor(today);
  await seedRole('appr_sales_blind', 'E2E overrides sales, no costs', ['session:read', 'sales:read', 'sales:override']);
  // The approver first: an account made after a request can't decide it.
  const approver = await apiSignIn(baseURL!, (await seedPerson('appr_sales_blind')).email);
  const maker = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `E2E Maker ${R}` })).email);
  try {
    const party = await send<{ id: string }>(maker, '/parties', { name: `Lines customer ${R}`, kinds: ['customer'], gstin: null, pan: null, composition: false,
      stateCode: '27', phone: null, email: null, addressLine1: '1 Road', addressLine2: null, city: 'Pune', pincode: '411001' });
    const { id: categoryId } = await send<{ id: string }>(maker, '/item-categories', { name: `Lines goods ${R}` });
    const { id: itemId } = await send<{ id: string }>(maker, '/items', { sku: `AL-${R}`, name: `Lines part ${R}`, categoryId, hsn: '8471', unit: 'NOS',
      barcode: null, serialised: false, hasChassis: false, purchasePrice: COST });
    const order = await send<{ id: string }>(maker, '/sales/orders', { partyId: party.id, businessDate: today, notes: null,
      lines: [{ itemId, qty: '3', rate: '100', discountPercent: '0' }] });
    await send(maker, `/sales/orders/${order.id}/override`, { id: order.id });
    await changePerson(page, (await approver.storageState()).cookies);
  } finally {
    await maker.dispose();
    await approver.dispose();
  }

  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/approvals');
  const row = page.getByRole('row').filter({ hasText: `Lines customer ${R}` });
  await row.getByRole('button', { name: /^Review/ }).click();
  const panel = page.locator('.approvals-panel');
  const lines = panel.getByRole('table', { name: 'Lines' });
  await expect(lines).toContainText(`Lines part ${R}`);
  await expect(lines).toContainText('100.00');
  await expect(lines.getByRole('row').filter({ hasText: `Lines part ${R}` })).toContainText('priced below the item’s cost');
  await expect(panel).not.toContainText('777');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await expectAccessible(page);
});
