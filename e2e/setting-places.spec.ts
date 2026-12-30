// RAD-277: the settings that name places show them by name and are picked by name; what is saved is still the id.
// The settings themselves are shared by every spec (the workshop's flow fits parts through them), so the page is given
// its values and the save is caught: the server's own checks of these ids are service-flow's.
import { randomUUID } from 'node:crypto';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson } from './people.ts';

const R = randomUUID().slice(0, 6).toUpperCase();

test('places are named in the list, picked by name and saved as ids, at 320 px', async ({ page, baseURL }) => {
  const admin = await apiSignIn(baseURL!, (await seedPerson('admin')).email);
  const place = async (code: string, name: string, kind: string) => {
    const res = await admin.post('/api/stock/locations', { headers: { 'idempotency-key': randomUUID() }, data: { code: `${code}${R}`, name: `${name} ${R}`, kind, partyId: null } });
    expect(res.status(), await res.text()).toBe(200);
    return ((await res.json()) as { id: string }).id;
  };
  const store = await place('SPS', 'Spares', 'stores');
  const bay = await place('SPB', 'Bay', 'service_bay');
  const old = await place('SPO', 'Old shelf', 'stores');
  const off = await admin.patch(`/api/stock/locations/${old}`, { headers: { 'idempotency-key': randomUUID() }, data: { id: old, active: false } });
  expect(off.status(), await off.text()).toBe(200);
  await page.context().addCookies((await admin.storageState()).cookies);
  await admin.dispose();

  const values: Record<string, string> = { 'service.parts_place': old, 'service.bay': '', 'stock.shopify_places': store };
  await page.route(/\/api\/settings(\?.*)?$/, async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { settings: { key: string; value: unknown; changed: boolean }[] };
    body.settings = body.settings.map((s) => (s.key in values ? { ...s, value: values[s.key], changed: false } : s));
    await route.fulfill({ response: res, json: body });
  });
  const saved: { key: string; value: unknown }[] = [];
  await page.route(/\/api\/settings\/(service|stock)\.[a-z_]+$/, async (route) => {
    saved.push({ key: route.request().url().split('/').pop()!, value: (route.request().postDataJSON() as { value: unknown }).value });
    await route.fulfill({ json: {} });
  });

  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/admin/settings');
  const row = (name: string) => page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) });
  await expect(row('The parts store')).toContainText(`Old shelf ${R}`); // switched off, still named
  await expect(row('Places counted as online stock')).toContainText(`Spares ${R}`);

  const dialog = page.getByRole('dialog');
  const change = async (name: string) => {
    await page.getByRole('button', { name: `Actions for ${name}`, exact: true }).click();
    await page.getByRole('menuitem', { name: 'Change' }).click();
  };
  const pick = async (label: string, text: string) => {
    await dialog.getByRole('combobox', { name: label }).fill(text);
    await page.getByRole('option', { name: text }).click();
  };
  const save = async () => {
    await dialog.getByRole('textbox', { name: 'Reason' }).fill('E2E: by name');
    await dialog.getByRole('button', { name: 'Save the setting' }).click();
    await expect(dialog).toHaveCount(0);
  };

  await change('The service bay');
  await pick('The service bay', `Bay ${R}`);
  // A pick alone is something to lose (RAD-277): closing asks, and saying no keeps it.
  const asked = page.waitForEvent('dialog');
  const closing = dialog.getByRole('button', { name: 'Cancel' }).click();
  const question = await asked;
  expect(question.message()).toBe('Leave without saving? What you typed will be lost.');
  await question.dismiss();
  await closing;
  await expectAccessible(page);
  await save();

  await change('Places counted as online stock');
  await pick('Places counted as online stock', `Bay ${R}`);
  await dialog.getByRole('button', { name: `Remove Spares ${R}` }).click();
  await pick('Places counted as online stock', `Spares ${R}`);
  await expectAccessible(page);
  await save();

  await change('The parts store');
  await dialog.getByRole('button', { name: `Remove Old shelf ${R}` }).click();
  await save();

  expect(saved).toEqual([{ key: 'service.bay', value: bay }, { key: 'stock.shopify_places', value: `${bay},${store}` }, { key: 'service.parts_place', value: null }]);
});
