// A number two customers share (RAD-278, D-072): the walk-in form lists both and takes neither until asked.
import { randomInt, randomUUID } from 'node:crypto';
import { expect, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

test('the walk-in form asks which of two customers with one number is buying (D-072)', async ({ page, baseURL }) => {
  const u = randomUUID().slice(0, 6).toUpperCase();
  const phone = `95${randomInt(10_000_000, 99_999_999)}`;
  const ids: string[] = [];
  for (const name of [`Asha ${u}`, `Bela ${u} Enterprises and Sporting Goods Distributors Private Limited`]) {
    const made = await page.request.post('/api/parties', { headers: { 'idempotency-key': randomUUID(), origin: new URL(baseURL!).origin },
      data: { name, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone, email: null,
        addressLine1: null, addressLine2: null, city: 'Pune', pincode: null } });
    expect(made.status(), await made.text()).toBe(200);
    ids.push(((await made.json()) as { id: string }).id);
  }
  await page.goto('/crm/walk-in');
  await page.getByLabel('Phone number').fill(phone);
  await expect(page.getByRole('radio', { name: 'Someone else' })).toBeChecked();
  // A long name wraps beside its button and doesn't squeeze it, on the narrowest phone.
  await page.setViewportSize({ width: 320, height: 800 });
  const bela = page.getByRole('radio', { name: new RegExp(`^Bela ${u}`) });
  expect((await bela.boundingBox())?.width).toBeGreaterThanOrEqual(20);
  await bela.check();
  await page.getByRole('radio', { name: 'Buying now: open the quick bill' }).check();
  await page.getByRole('button', { name: 'Open the quick bill' }).click();
  await expect(page).toHaveURL(new RegExp(`/sales/quick-bill\\?party=${ids[1]}$`));
});
