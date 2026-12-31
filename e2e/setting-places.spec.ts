// RAD-277: the settings that name places, a money account or the price list show them by name and are picked by name;
// what is saved is still the id. The settings are shared by every spec (the workshop's flow fits parts through them), so
// the page is given its values and the save is caught: the server's own checks of these ids are service-flow's.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson } from './people.ts';

const R = randomUUID().slice(0, 6).toUpperCase();
const LEAVE = 'Leave without saving? What you typed will be lost.';

/** An admin signed in on the page at 320 px, the settings' values swapped for `values` and every save caught. */
async function open(page: Page, baseURL: string, values: Record<string, unknown>) {
  const admin = await apiSignIn(baseURL, (await seedPerson('admin')).email);
  await page.context().addCookies((await admin.storageState()).cookies);
  await page.route(/\/api\/settings(\?.*)?$/, async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { settings: { key: string; value: unknown; changed: boolean }[] };
    body.settings = body.settings.map((s) => (s.key in values ? { ...s, value: values[s.key], changed: false } : s));
    await route.fulfill({ response: res, json: body });
  });
  const saved: { key: string; value: unknown }[] = [];
  await page.route(/\/api\/settings\/(service|stock|sales)\.[a-z_]+$/, async (route) => {
    saved.push({ key: route.request().url().split('/').pop()!, value: (route.request().postDataJSON() as { value: unknown }).value });
    await route.fulfill({ json: {} });
  });
  await page.setViewportSize({ width: 320, height: 640 });
  const create = async (path: string, data: unknown) => {
    const res = await admin.post(path, { headers: { 'idempotency-key': randomUUID() }, data });
    expect(res.status(), await res.text()).toBe(200);
    return ((await res.json()) as { id: string }).id;
  };
  return { admin, saved, create };
}

function screen(page: Page) {
  const dialog = page.getByRole('dialog');
  return {
    dialog,
    row: (name: string) => page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) }),
    change: async (name: string) => {
      await page.getByRole('button', { name: `Actions for ${name}`, exact: true }).click();
      await page.getByRole('menuitem', { name: 'Change' }).click();
    },
    pick: async (label: string, text: string) => {
      await dialog.getByRole('combobox', { name: label }).fill(text);
      await page.getByRole('option', { name: text }).click();
    },
    reason: () => dialog.getByRole('textbox', { name: 'Reason' }).fill('E2E: by name'),
    press: () => dialog.getByRole('button', { name: 'Save the setting' }).click(),
    /** Closing with something unsaved asks; said no, it stays. */
    asks: async () => {
      const asked = page.waitForEvent('dialog');
      const closing = dialog.getByRole('button', { name: 'Cancel' }).click();
      const question = await asked;
      expect(question.message()).toBe(LEAVE);
      await question.dismiss();
      await closing;
    },
  };
}

test('places are named in the list, picked by name and saved as ids, at 320 px', async ({ page, baseURL }) => {
  const values: Record<string, string> = { 'service.bay': '' };
  const { admin, saved, create } = await open(page, baseURL!, values);
  const place = (code: string, name: string, kind: string) => create('/api/stock/locations', { code: `${code}${R}`, name, kind, partyId: null });
  const store = await place('SPS', `Spares ${R}`, 'stores');
  const bay = await place('SPB', `Bay ${R}`, 'service_bay');
  const long = `Longshelfwithnospacesatall${R}xxxxx`;
  await place('SPL', long, 'stores');
  const old = await place('SPO', `Old shelf ${R}`, 'stores');
  const off = await admin.patch(`/api/stock/locations/${old}`, { headers: { 'idempotency-key': randomUUID() }, data: { id: old, active: false } });
  expect(off.status(), await off.text()).toBe(200);
  await admin.dispose();
  Object.assign(values, { 'service.parts_place': old, 'stock.shopify_places': store });
  const { dialog, row, change, pick, reason, press, asks } = screen(page);
  const save = async () => { await reason(); await press(); await expect(dialog).toHaveCount(0); };

  await page.goto('/admin/settings');
  await expect(row('The parts store')).toContainText(`Old shelf ${R}`); // switched off, still named
  await expect(row('Places counted as online stock')).toContainText(`Spares ${R}`);

  await change('The service bay');
  await pick('The service bay', `Bay ${R}`);
  await asks(); // a pick alone is something to lose
  await expectAccessible(page);
  await save();

  await change('Places counted as online stock');
  const box = dialog.getByRole('combobox', { name: 'Places counted as online stock' });
  await dialog.getByRole('button', { name: `Remove Spares ${R}` }).click();
  await expect(box).toBeFocused();
  await asks(); // so is a removal
  // A name typed and not picked is said, not dropped.
  await box.fill('nothing picked');
  await reason();
  await press();
  await expect(box).toHaveAccessibleDescription(/Pick one from the list, or empty the search box/);
  await box.fill('');
  await pick('Places counted as online stock', long);
  const chosen = dialog.getByRole('list', { name: 'Places chosen' });
  expect(await chosen.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0); // a long name wraps
  await dialog.getByRole('button', { name: `Remove ${long}` }).click();
  await pick('Places counted as online stock', `Bay ${R}`);
  await pick('Places counted as online stock', `Spares ${R}`);
  await expectAccessible(page);
  await save();

  await change('The parts store');
  await dialog.getByRole('button', { name: `Remove Old shelf ${R}` }).click();
  await save();

  expect(saved).toEqual([{ key: 'service.bay', value: bay }, { key: 'stock.shopify_places', value: `${bay},${store}` }, { key: 'service.parts_place', value: null }]);
});

test('an account and the price list are picked and shown by name', async ({ page, baseURL }) => {
  const values: Record<string, unknown> = {};
  const { admin, saved, create } = await open(page, baseURL!, values);
  const res = await admin.get('/api/money-accounts?input=%7B%7D');
  const { items } = (await res.json()) as { items: { id: string; name: string }[] };
  const [first, second] = items;
  await create('/api/price-lists', { name: `Counter ${R}`, taxInclusive: true });
  await admin.dispose();
  values['sales.card_account'] = first!.id;
  values['sales.default_price_list'] = null;
  const { dialog, row, change, reason, press, asks } = screen(page);

  await page.goto('/admin/settings');
  await expect(row('Account for card payments')).toContainText(first!.name);
  await change('Account for card payments');
  await dialog.getByRole('combobox', { name: 'Account for card payments' }).selectOption({ label: second!.name });
  await asks();
  await expectAccessible(page);
  await reason();
  await press();
  await expect(dialog).toHaveCount(0);

  await change('Default price list');
  await dialog.getByRole('combobox', { name: 'Default price list' }).fill(`Counter ${R}`);
  await reason();
  await press(); // typed, not picked
  const list = dialog.getByRole('combobox', { name: 'Default price list' });
  await expect(list).toHaveAccessibleDescription(/Pick one from the list/);
  // The cursor comes back with the list open, to pick from; Escape closes it and it stays closed.
  await expect(list).toBeFocused();
  await expect(list).toHaveAttribute('aria-expanded', 'true');
  await list.press('Escape');
  await expect(list).toHaveAttribute('aria-expanded', 'false');
  await dialog.getByRole('textbox', { name: 'Reason' }).focus();
  await list.focus();
  await page.getByRole('option', { name: `Counter ${R}` }).click();
  await expect(list).toBeFocused();
  await expect(list).toHaveAttribute('aria-expanded', 'false'); // picked
  await asks();

  expect(saved).toEqual([{ key: 'sales.card_account', value: second!.id }]);
});

test('the default price list opens with the present one, and a change of only the reason keeps it', async ({ page, baseURL }) => {
  const values: Record<string, unknown> = {};
  const { admin, saved, create } = await open(page, baseURL!, values);
  const id = await create('/api/price-lists', { name: `Present ${R}`, taxInclusive: true });
  await admin.dispose();
  values['sales.default_price_list'] = id;
  const { dialog, change, reason, press } = screen(page);

  await page.goto('/admin/settings');
  await change('Default price list');
  const list = dialog.getByRole('combobox', { name: 'Default price list' });
  await expect(list).toHaveValue(`Present ${R}`);
  await list.fill(''); // emptying the search box is not clearing the setting
  await reason();
  await expect(list).toHaveValue(`Present ${R}`);
  await press();
  await expect(dialog).toHaveCount(0);
  expect(saved).toEqual([{ key: 'sales.default_price_list', value: id }]);
});

test('a dropped read of the accounts says so and can be tried again', async ({ page, baseURL }) => {
  const values: Record<string, string> = {};
  const { admin } = await open(page, baseURL!, values);
  const res = await admin.get('/api/money-accounts?input=%7B%7D');
  const [first] = ((await res.json()) as { items: { id: string; name: string }[] }).items;
  await admin.dispose();
  values['sales.card_account'] = first!.id;
  const accounts = (u: URL) => u.pathname === '/api/money-accounts';
  await page.route(accounts, (route) => route.abort('aborted'));
  const { row } = screen(page);
  await page.goto('/admin/settings');
  const card = row('Account for card payments');
  const again = card.getByRole('button', { name: 'Try again' });
  await expect(again).toBeVisible();
  await expect(card).not.toContainText('not shown to you');
  await page.unroute(accounts);
  await again.click();
  await expect(card).toContainText(first!.name);
});
