// SCRATCH, never merged: pictures of the settings that name places (RAD-277), with made-up data.
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { apiSignIn, seedPerson } from './people.ts';

for (const [width, height] of [[1366, 768], [320, 640]] as const) {
  test(`places ${width}`, async ({ page, baseURL }) => {
    const u = randomUUID().slice(0, 4).toUpperCase();
    const admin = await apiSignIn(baseURL!, (await seedPerson('admin')).email);
    const place = async (code: string, name: string, kind: string) => {
      const res = await admin.post('/api/stock/locations', { headers: { 'idempotency-key': randomUUID() }, data: { code: `${code}${u}`, name: `${name} ${u}`, kind, partyId: null } });
      expect(res.status(), await res.text()).toBe(200);
      return ((await res.json()) as { id: string }).id;
    };
    const store = await place('SHS', 'Spares store', 'stores');
    const bay = await place('SHB', 'Workshop bay', 'service_bay');
    const shop = await place('SHO', 'Online shelf', 'stores');
    await page.context().addCookies((await admin.storageState()).cookies);
    await admin.dispose();
    const values: Record<string, string> = { 'service.parts_place': store, 'service.bay': bay, 'stock.shopify_places': `${store},${shop}` };
    await page.route(/\/api\/settings(\?.*)?$/, async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { settings: { key: string }[] };
      body.settings = body.settings.map((s) => (s.key in values ? { ...s, value: values[s.key] } : s));
      await route.fulfill({ response: res, json: body });
    });
    await page.setViewportSize({ width, height });
    await page.goto('/admin/settings');
    const shot = (name: string) => page.screenshot({ path: `shots/${name}-${width}.png` });
    for (const [name, file] of [['The parts store', 'service'], ['Places counted as online stock', 'online']] as const) {
      const row = page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) });
      await expect(row).toContainText(u);
      await row.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await shot(`list-${file}`);
    }
    for (const [name, file] of [['The service bay', 'one'], ['Places counted as online stock', 'many']] as const) {
      await page.getByRole('button', { name: `Actions for ${name}`, exact: true }).click();
      await page.getByRole('menuitem', { name: 'Change' }).click();
      const box = page.getByRole('dialog').getByRole('combobox', { name });
      await expect(box).toBeVisible();
      await shot(`dialog-${file}`);
      await box.fill(u);
      await expect(page.getByRole('option').first()).toBeVisible();
      await shot(`dialog-${file}-open`);
      await page.keyboard.press('Escape');
      await page.goto('/admin/settings');
    }
  });
}
