// Test round only (#1059, D-065): goods made by a job worker, their serials spelled other ways; and one receipt again. Made-up data.
import { expect, expectAccessible, test } from './fixtures.ts';
import { btn, call, main, sql, today } from './o3.ts';
import { batchId, behind, ids, item, receive, seed, STORE, u } from './o250.ts';
import { stateFor } from './people.ts';
test.use({ storageState: stateFor('admin'), actionTimeout: 15_000, expectedStatuses: [409, 422] });
test.describe.configure({ timeout: 150_000 });
const say = (what: string, v: unknown) => console.log(`O1059b ${what} => ${JSON.stringify(v)}`);
test.beforeAll(async ({ browser, baseURL }) => { test.setTimeout(240_000); await seed(browser, baseURL!); });
test('1059 job work receipt: a made unit spelled another way', async ({ page, browser, baseURL }) => {
  let made = '', name = `JW made ${u}`, challan = '';
  await behind(browser, baseURL!, async (r) => { const { id: categoryId } = await call<{ id: string }>(r, 'post', '/item-categories', { name: `JW goods ${u}` }); made = (await call<{ id: string }>(r, 'post', '/items', { sku: `JW-${u}`, name, categoryId, hsn: '9503', unit: 'NOS', barcode: null, serialised: true, hasChassis: false, purchasePrice: '30' })).id;
    await call(r, 'post', '/stock/locations', { code: `JW-${u}`, name: `JW place ${u}`, kind: 'job_work', partyId: ids.supplier });
    challan = (await call<{ id: string }>(r, 'post', '/stock/job-work/challans', { fromId: ids.store, partyId: ids.supplier, businessDate: today, notes: null, lines: [{ itemId: item('plain').id, qty: '20', batches: [{ batchId: await batchId(item('plain').id, 'B1'), qty: '20' }], serials: [] }] })).id; });
  await receive(made, ids.store, [{ no: 'M1', qty: '1' }], [{ serialNo: 'JW-1234', chassisNo: undefined as unknown as string }]);
  await page.goto(`/stock/job-work/receipts/new?challan=${challan}`); await page.getByLabel('Comes into').selectOption({ label: STORE }); const c = page.getByRole('combobox', { name: 'Item made' }); await c.fill(name); await page.getByRole('option', { name }).first().click(); await page.getByLabel('Charge for each').fill('10'); const box = page.getByLabel('Serial numbers made'), used = page.getByRole('group', { name: 'Used', exact: true }).getByLabel(/^From batch/);
  const press = async (serials: string[]) => { await page.getByLabel('How many made').fill(String(serials.length)); await used.fill(String(serials.length)); await box.fill(serials.join('\n')); const [res] = await Promise.all([page.waitForResponse((x) => x.request().method() === 'POST' && /job-work\/receipts$/.test(new URL(x.url()).pathname)), btn(page, 'Receive and number it').click()]); const ok = res.status() === 200; if (!ok) await expect(main(page).locator('.kit-form-alert').first()).toBeVisible(); return { status: res.status(), said: ok ? [] : await main(page).locator('.kit-form-alert, .kit-field-error').allInnerTexts(), onBox: ok ? null : await box.getAttribute('aria-invalid'), kept: ok ? null : await box.inputValue() }; };
  for (const s of ['JW1234', 'J-W1234', 'jw-12-34']) { const got = await press([s]); say(`"${s}" while JW-1234 is held`, got); expect(got.status).toBe(422); expect(got.said.join(' ')).toContain('This item already has JW-1234. Type it that way if it’s the same unit.'); }
  const twice = await press(['KN-77', 'KN77']); say('KN-77 and KN77 together', twice); expect(twice.status).toBe(422); const same = await press(['JW-1234']); say('JW-1234 as it is held', same); expect(same.status).toBe(422); expect(same.said.join(' ')).toContain('JW-1234 is already in stock');
  await expectAccessible(page); expect((await sql('select serial_no from radcore.units where item_id = $1', [made])).map((r) => r['serial_no'])).toEqual(['JW-1234']);
  const fine = await press(['JW-1235', 'KN-78']); say('two new serials', fine); expect(fine.status).toBe(200); await expect(page).toHaveURL(/job-work\/receipts\/[0-9a-f-]{36}$/); expect((await sql('select serial_no from radcore.units where item_id = $1 order by 1', [made])).map((r) => r['serial_no'])).toEqual(['JW-1234', 'JW-1235', 'KN-78']);
});
