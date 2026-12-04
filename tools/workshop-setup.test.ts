// RAD-190 (ADR-011 §6, §11) on a real PostgreSQL, as the app login: the workshop's setup. Product types are unique by
// name; a checklist is rewritten whole; a model is an item with a type and warranty; a part is a stock item of one type
// whose fits are models of that type only, priced from the default list. Each test makes its own items and types.
import { randomBytes, randomUUID } from 'node:crypto';
import { AppError, Settings, type Ctx, type Principal } from '@radcore/lib-platform';
import { createDatabase, runInTransaction } from '@radcore/lib-platform/runtime';
import {
  addProductType, changeProductType, serviceSetup, servicePartsOf, setChecklist, setServiceModel, setServicePart,
} from '@radcore/lib-service';
import { putChecklist } from '@radcore/lib-service/contract';
import { addCategory, addItem } from '@radcore/lib-stock';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { priceListFrom } from './price-list-fixture.ts';

const url = process.env['TEST_DATABASE_URL'];
const superUrl = process.env['TEST_DATABASE_SUPERUSER_URL'];
const WRITE = { readOnly: false, isolation: 'read committed' } as const;
const SETUP: Principal = { kind: 'system', name: 'test-setup', permissions: ['jobs:setup', 'items:write', 'cost:read', 'prices:read'] };
const tag = () => randomBytes(4).toString('hex').toUpperCase();

it.runIf(process.env['CI'] && !url)('has its test database in CI', () => {
  expect.fail('TEST_DATABASE_URL is not set: in CI the workshop setup tests must run, not skip');
});

describe.skipIf(!url || !superUrl)('workshop setup', { timeout: 30_000 }, () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const su = new pg.Pool({ connectionString: superUrl, max: 1 });
  const db = createDatabase(pool);
  afterAll(async () => {
    await pool.end();
    await su.end();
  });
  const as = <R>(fn: (ctx: Ctx) => Promise<R>) => runInTransaction(db, WRITE, SETUP, randomUUID(), fn);
  const refused = (p: Promise<unknown>) => p.then(() => 'saved', (e: unknown) =>
    (e instanceof AppError ? e.code : (e as { cause?: { constraint?: string } }).cause?.constraint ?? String(e)));
  const items = (n: number) => as(async (ctx) => {
    const { id: categoryId } = await addCategory(ctx, { name: `Workshop ${tag()}` });
    const out: string[] = [];
    for (let i = 0; i < n; i += 1) {
      out.push((await addItem(ctx, { sku: `WS-${tag()}`, name: `Item ${tag()}`, categoryId, hsn: '8714', unit: 'NOS', barcode: null,
        serialised: false, hasChassis: false, purchasePrice: null })).id);
    }
    return out;
  });
  const type = () => as((ctx) => addProductType(ctx, { name: `Type ${tag()}` }));

  it('keeps product types unique by name, whatever the case and spacing, and switches them off', async () => {
    const name = `Unicycle ${tag()}`;
    const { id } = await as((ctx) => addProductType(ctx, { name }));
    expect(await refused(as((ctx) => addProductType(ctx, { name: ` ${name.toLowerCase()}  ` })))).toBe('ux_product_types_name_key');
    await as((ctx) => changeProductType(ctx, { id, name, active: false }));
    expect((await as(serviceSetup)).types.find((t) => t.id === id)?.active).toBe(false);
  });

  it('rewrites a checklist whole, in order, and refuses 41 lines or one over 60 characters', async () => {
    const { id } = await type();
    await as((ctx) => setChecklist(ctx, { id, items: ['Tyre pressure', 'Brakes', 'Lights'] }));
    await as((ctx) => setChecklist(ctx, { id, items: ['Lights', 'Charger'] }));
    expect((await as(serviceSetup)).types.find((t) => t.id === id)?.checklist).toEqual(['Lights', 'Charger']);
    expect(putChecklist.input.safeParse({ id, items: Array.from({ length: 41 }, () => 'x') }).success).toBe(false);
    expect(putChecklist.input.safeParse({ id, items: ['x'.repeat(61)] }).success).toBe(false);
    expect(putChecklist.input.safeParse({ id, items: Array.from({ length: 40 }, () => 'x'.repeat(60)) }).success).toBe(true);
  });

  it('makes an item a model, with or without a type, and a part that fits one model, priced from the default list', async () => {
    const [m1 = '', m2 = '', part = ''] = await items(3);
    const { id: typeId } = await type();
    await as((ctx) => setServiceModel(ctx, { itemId: m1, productTypeId: typeId, warrantyMonths: 12 }));
    await as((ctx) => setServiceModel(ctx, { itemId: m2, productTypeId: null, warrantyMonths: 6 }));
    expect((await as(serviceSetup)).models.find((m) => m.itemId === m2)).toMatchObject({ productTypeId: null, warrantyMonths: 6 });
    // m2 has no type, so it isn't of the part's.
    expect(await refused(as((ctx) => setServicePart(ctx, { itemId: part, productTypeId: typeId, warrantyMonths: 3, active: true, fits: [m2] }))))
      .toBe('model_not_of_type');
    await as((ctx) => setServicePart(ctx, { itemId: part, productTypeId: typeId, warrantyMonths: 3, active: true, fits: [m1] }));
    const listId = await priceListFrom(su, '2026-01-01', { [part]: '1250.50' });
    const priced = await runInTransaction(db, WRITE, SETUP, randomUUID(), (ctx) =>
      servicePartsOf({ ...ctx, settings: new Settings([{ key: 'sales.default_price_list', value: listId }]) }, { productTypeId: typeId }));
    expect(priced.parts).toEqual([expect.objectContaining({ itemId: part, warrantyMonths: 3, active: true, fits: [m1],
      price: '1250.500000' })]);
    // Without prices:read the rate stays out of the setup read.
    const hidden = await runInTransaction(db, WRITE, { ...SETUP, permissions: ['jobs:setup'] }, randomUUID(), (ctx) =>
      servicePartsOf({ ...ctx, settings: new Settings([{ key: 'sales.default_price_list', value: listId }]) }, { productTypeId: typeId }));
    expect(hidden.parts[0]?.price).toBeNull();
    // m1 fits a part of this type: another type, or none, would break that, so it is refused; the same type is fine.
    const { id: otherType } = await type();
    expect(await refused(as((ctx) => setServiceModel(ctx, { itemId: m1, productTypeId: otherType, warrantyMonths: 12 })))).toBe('model_has_parts');
    expect(await refused(as((ctx) => setServiceModel(ctx, { itemId: m1, productTypeId: null, warrantyMonths: 12 })))).toBe('model_has_parts');
    await as((ctx) => setServiceModel(ctx, { itemId: m1, productTypeId: typeId, warrantyMonths: 18 }));
    // Fits rewritten: none now means every model of the type.
    await as((ctx) => setServicePart(ctx, { itemId: part, productTypeId: typeId, warrantyMonths: 3, active: false, fits: [] }));
    expect((await as((ctx) => servicePartsOf(ctx, { productTypeId: typeId }))).parts[0]).toMatchObject({ fits: [], active: false, price: null });
  });
});
