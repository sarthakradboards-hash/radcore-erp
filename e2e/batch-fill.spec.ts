// RAD-277: a new transfer's batch boxes are filled from the line's quantity, the batch that came in first taken first; a
// box the person wrote in stays; what is short is said; and a place with none of the item says so and where it is.
import { randomBytes, randomUUID } from 'node:crypto';
import { indiaDate, percentString, quantityString, unitPriceString } from '@radcore/lib-common';
import { putGstRate } from '@radcore/lib-gst';
import type { Ctx, Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import { addCategory, addItem, addPlace } from '@radcore/lib-stock';
import type { Locator, Page } from '@playwright/test';
import pg from 'pg';
import { postDocument, SOURCE_TABLE } from '../tools/stock-posting.ts';
import { expect, test } from './fixtures.ts';
import { seedCompany, stateFor } from './people.ts';
import { openYearFor } from './seed-stock.ts';

const APP_URL = process.env['E2E_DATABASE_URL'] ?? 'postgres://radcore_app@127.0.0.1:5432/radcore_e2e';
test.use({ storageState: stateFor('admin') });

const u = randomBytes(3).toString('hex').toUpperCase();
const item = `Filled charger ${u}`;
const full = `Filled stockroom ${u}`;
const empty = `Filled showroom ${u}`;

test.beforeAll(async () => {
  await seedCompany();
  const [before, today] = [indiaDate(new Date(Date.now() - 2 * 86_400_000)), indiaDate(new Date())];
  await openYearFor(before);
  await openYearFor(today);
  const pool = new pg.Pool({ connectionString: APP_URL, max: 1 });
  try {
    const staff: Principal = { kind: 'user', userId: randomUUID(), ownScope: [], permissions: ['items:write', 'locations:write', 'gst:write', 'cost:read'] };
    await runInTransaction(createDatabase(pool), { readOnly: false, isolation: 'read committed' }, staff, randomUUID(), async (ctx: Ctx) => {
      const { id: categoryId } = await addCategory(ctx, { name: `Filled cat ${u}` });
      const hsn = `8508${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
      await putGstRate(ctx, { hsn, effectiveFrom: '2025-04-01', rate: percentString().parse('18'), source: 'E2E', note: null, reason: 'E2E' });
      const { id: itemId } = await addItem(ctx, { sku: `FL-${u}`, name: item, categoryId, hsn, unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: null });
      const { id: locationId } = await addPlace(ctx, { code: `FR${u}`, name: full, kind: 'stores' });
      await addPlace(ctx, { code: `FS${u}`, name: empty, kind: 'store' });
      // The one that came in first has the later name, so number order would give it away.
      for (const [businessDate, batchNo, qty] of [[before, 'Z1', '3'], [today, 'A1', '10']] as const) {
        await postDocument(ctx, { sourceTable: SOURCE_TABLE, sourceId: randomUUID(), businessDate, ins: [{ itemId, locationId,
          qty: quantityString().parse(qty), rate: unitPriceString().parse('100'), batches: [{ batchNo, qty: quantityString().parse(qty) }] }] });
      }
    });
  } finally { await pool.end(); }
});

async function pick(page: Page, label: RegExp, text: string, within: Locator | Page = page) {
  const c = within.getByRole('combobox', { name: label });
  await c.click();
  await c.fill(text);
  await page.getByRole('option', { name: new RegExp(text) }).first().click();
}

test('batch quantities are filled oldest first, a typed one is kept, and a place with none says where it is', async ({ page }) => {
  await page.goto('/stock/transfers/new');
  const line = page.getByRole('group', { name: /^Line 1\b/ });
  await pick(page, /^From$/, full);
  await pick(page, /^Item/, item, line);
  const qty = line.getByLabel('Quantity', { exact: true });
  const [first, later] = [line.getByLabel(/^From batch Z1 /), line.getByLabel(/^From batch A1 /)];
  await qty.fill('5');
  await expect(first).toHaveValue('3');
  await expect(later).toHaveValue('2');
  await later.fill('4');
  await qty.fill('6');
  await expect(first).toHaveValue('2');
  await expect(later).toHaveValue('4');
  await qty.fill('20');
  await expect(line.getByText('7 short')).toBeVisible();
  await pick(page, /^From$/, empty);
  await expect(line.getByText(`None at ${empty}. It is held at ${full}.`)).toBeVisible();
  await expect(line.getByRole('group', { name: 'Take from these batches' })).toHaveCount(0);
});
