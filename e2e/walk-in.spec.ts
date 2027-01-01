// The walk-in form (RAD-123): a known phone shows the customer and opens the quick bill filled in; a new number is saved once and the
// same number joins its lead; a failed customer check says so rather than "no such customer"; and it holds at 320 px.
import { randomInt, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { indiaDate } from '@radcore/lib-common';
import { expect, expectAccessible, test } from './fixtures.ts';
import { apiSignIn, seedPerson, seedRole, stateFor } from './people.ts';
import { openYearFor, receiveStock } from './seed-stock.ts';

const u = randomUUID().slice(0, 6).toUpperCase();
const KNOWN = `Walk-in known ${u}`;
const phone = () => `9${String(randomInt(100_000_000, 999_999_999))}`;
const KNOWN_PHONE = phone();
const BLIND = 'walkin_blind';
const REASON = `Walk-in too dear ${u}`;
let reasonId = '';
const NOTE = 'A scooter for the commute';
const PLACE = `Walk-in store ${u}`;
const BARCODE = `WI${u}0001`;

test.beforeAll(async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ storageState: stateFor('admin'), baseURL: baseURL! });
  try {
    const post = async <T>(path: string, data: unknown, method: 'post' | 'put' = 'post') => {
      const res = await admin.request[method](`/api${path}`, { headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` }, data });
      expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
      return (await res.json()) as T;
    };
    await post('/parties', { name: KNOWN, kinds: ['customer'], gstin: null, pan: null, composition: false, stateCode: '27', phone: KNOWN_PHONE, email: null,
      addressLine1: null, addressLine2: null, city: null, pincode: null });
    reasonId = (await post<{ id: string }>('/lead-lists/lost-reasons', { label: REASON })).id;
    // One item in stock, so the quick bill can get as far as the customer box.
    const today = indiaDate(new Date());
    await openYearFor(today);
    await post('/gst/rates', { hsn: '9503', effectiveFrom: '2020-01-01', rate: '5', source: 'E2E notification', note: null, reason: 'E2E: GST rate' }, 'put');
    const { id: categoryId } = await post<{ id: string }>('/item-categories', { name: `Walk-in goods ${u}` });
    const item = await post<{ id: string }>('/items', { sku: `WI-${u}`, name: `Walk-in part ${u}`, categoryId, hsn: '9503', unit: 'NOS', barcode: BARCODE,
      serialised: false, hasChassis: false, purchasePrice: '30' });
    const place = await post<{ id: string }>('/stock/locations', { code: `WI-${u}`, name: PLACE, kind: 'store' });
    await receiveStock([{ itemId: item.id, qty: '5', rate: '30' }], place.id, today);
  } finally {
    await admin.close();
  }
});

/** Every address the page shows is kept, so a phone number in one of them fails the test (it would reach history and logs). */
const addresses = (page: Page) => {
  const seen: string[] = [];
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) seen.push(f.url()); });
  return seen;
};
const number = (page: Page) => page.getByLabel('Phone number');
/** The page at 320 px: nothing sideways, and axe clean. */
async function narrow(page: Page) {
  const wide = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await expectAccessible(page);
  await page.setViewportSize(wide);
}

/** The lead as the server holds it, by the id in the page's address. */
async function leadOf(page: Page) {
  const id = page.url().split('/').pop()!;
  const res = await page.request.get(`/api/leads/${id}?input=${encodeURIComponent(JSON.stringify({ id }))}`);
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()) as { stage: string; followUpOn: string | null; notes: string | null; modelWanted: string | null; lostReasonId: string | null; name: string | null };
}
async function fillVisit(page: Page, phoneNo: string, outcome: string) {
  await page.goto('/crm/walk-in');
  await number(page).fill(phoneNo);
  await page.getByLabel('Name', { exact: true }).fill(`Walk-in ${outcome} ${u}`);
  await page.getByLabel('What are they interested in?').fill(NOTE);
  await page.getByLabel(outcome).check();
}


test.describe('as the admin', () => {
  test.use({ storageState: stateFor('admin') });
  test('a known phone shows the customer, and Buying now opens the quick bill with them and the number filled in', async ({ page }) => {
    const seen = addresses(page);
    await page.goto('/crm/walk-in');
    await expect(number(page)).toBeFocused();
    await number(page).fill(KNOWN_PHONE);
    await expect(page.getByText(`${KNOWN} is already a customer.`)).toBeVisible();
    await expectAccessible(page);
    await narrow(page);
    // Their name is filled in and not editable; the outcomes are the same as anyone's.
    await expect(page.getByRole('group', { name: 'Name' })).toContainText(KNOWN);
    await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveCount(0);
    await page.getByLabel('Buying now: open the quick bill').check();
    await page.getByRole('button', { name: 'Open the quick bill' }).click();
    await expect(page).toHaveURL(/\/sales\/quick-bill\?party=[0-9a-f-]{36}$/);
    await page.getByLabel('Goods leave from').selectOption({ label: PLACE });
    await page.getByRole('searchbox', { name: 'Search or scan' }).fill(BARCODE);
    await page.getByRole('searchbox', { name: 'Search or scan' }).press('Enter');
    await page.getByLabel('Rate before GST').fill('100.00');
    await expect(page.getByRole('combobox', { name: 'Named customer' })).toHaveValue(KNOWN);
    await expect(page.getByLabel('Find by mobile number')).toHaveValue(new RegExp(`${KNOWN_PHONE}$`));
    await page.getByRole('button', { name: 'Go to payment', exact: true }).click();
    expect(seen.filter((a) => a.includes(KNOWN_PHONE))).toEqual([]);
  });

  test('a known customer who does not buy has the visit recorded, and no second customer is made', async ({ page }) => {
    await page.goto('/crm/walk-in');
    await number(page).fill(KNOWN_PHONE);
    await expect(page.getByRole('group', { name: 'Name' })).toContainText(KNOWN);
    await page.getByLabel('What are they interested in?').fill(NOTE);
    await page.getByLabel('Just looking').check();
    await page.getByRole('button', { name: 'Save the visit' }).click();
    await expect(page).toHaveURL(/\/crm\/leads\/[0-9a-f-]{36}$/);
    expect(await leadOf(page)).toMatchObject({ name: KNOWN, stage: 'new', modelWanted: NOTE });
    // From the page itself: a phone lookup is answered only to the app's own requests.
    const found = await page.evaluate(async (input) => (await (await fetch('/api/parties/find', { method: 'POST', headers: { 'content-type': 'application/json' }, body: input })).json()) as { items: unknown[] },
      JSON.stringify({ filter: { phone: KNOWN_PHONE }, limit: 50 }));
    expect(found.items).toHaveLength(1);
  });

  test('no request from the walk-in form or the quick bill has the phone number in its address (RAD-236)', async ({ page }) => {
    const sent: { method: string; url: string; body: string }[] = [];
    page.on('request', (r) => sent.push({ method: r.method(), url: decodeURIComponent(r.url()), body: r.postData() ?? '' }));
    await page.goto('/crm/walk-in');
    await number(page).fill(KNOWN_PHONE);
    await expect(page.getByRole('group', { name: 'Name' })).toContainText(KNOWN);
    await page.getByLabel('Buying now: open the quick bill').check();
    await page.getByRole('button', { name: 'Open the quick bill' }).click();
    await expect(page).toHaveURL(/\/sales\/quick-bill\?party=[0-9a-f-]{36}$/);
    // The quick bill finds the same customer by the number typed into its own box, on the items step.
    await page.getByLabel('Goods leave from').selectOption({ label: PLACE });
    await page.getByRole('searchbox', { name: 'Search or scan' }).fill(BARCODE);
    await page.getByRole('searchbox', { name: 'Search or scan' }).press('Enter');
    await expect(page.getByRole('group', { name: `Walk-in part ${u}` })).toBeVisible();
    await page.getByLabel('Rate before GST').fill('100');
    await page.getByLabel('Find by mobile number').fill(`+91 ${KNOWN_PHONE}`);
    await expect(page.getByText(`A customer with this number exists: ${KNOWN}.`)).toBeVisible();
    await page.getByRole('button', { name: 'Go to payment', exact: true }).click();
    // The shell's search, where people type a phone too, asks in a body as well.
    await page.keyboard.press('Control+k');
    await page.getByRole('dialog', { name: 'Search' }).getByLabel('Find a party, item, job, lead or document').fill(KNOWN_PHONE);
    await expect.poll(() => sent.some((r) => r.url.endsWith('/api/search/find') && r.method === 'POST' && r.body.includes(KNOWN_PHONE))).toBe(true);
    const lookups = sent.filter((r) => r.url.includes('/api/parties'));
    expect(lookups.filter((r) => r.method === 'POST' && r.url.endsWith('/api/parties/find') && r.body.includes(KNOWN_PHONE)).length, 'both lookups were made, in a body').toBeGreaterThanOrEqual(2);
    expect(sent.filter((r) => r.url.includes(KNOWN_PHONE)).map((r) => r.url), 'no address holds the number').toEqual([]);
  });

  test('the phone hint tells the rule: a foreign number with its country code is fine, a short one is refused', async ({ page }) => {
    await page.goto('/crm/walk-in');
    await expect(page.getByText(/read as an Indian number of 10 digits; \+91 or another country code is fine/)).toBeVisible();
    await number(page).fill('12345');
    await page.getByRole('button', { name: 'Save the visit' }).click();
    await expect(page.getByText('Enter a valid phone number')).toBeVisible();
  });

  test('Buying now for a new number carries the phone in memory, not in the address, saves no lead, and a reload opens blank', async ({ page }) => {
    const mine = phone();
    const seen = addresses(page);
    await page.goto('/crm/walk-in');
    await number(page).fill(mine);
    await page.getByLabel('Name', { exact: true }).fill(`Walk-in buyer ${u}`);
    await page.getByLabel('Buying now: open the quick bill').check();
    await page.getByRole('button', { name: 'Open the quick bill' }).click();
    await expect(page).toHaveURL(/\/sales\/quick-bill$/);
    await page.getByLabel('Goods leave from').selectOption({ label: PLACE });
    await page.getByRole('searchbox', { name: 'Search or scan' }).fill(BARCODE);
    await page.getByRole('searchbox', { name: 'Search or scan' }).press('Enter');
    await page.getByLabel('Rate before GST').fill('100.00');
    await expect(page.getByLabel('Find by mobile number')).toHaveValue(mine);
    await page.getByRole('button', { name: 'Go to payment', exact: true }).click();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Quick bill', level: 1 })).toBeVisible();
    await page.getByLabel('Goods leave from').selectOption({ label: PLACE });
    await page.getByRole('searchbox', { name: 'Search or scan' }).fill(BARCODE);
    await page.getByRole('searchbox', { name: 'Search or scan' }).press('Enter');
    await page.getByLabel('Rate before GST').fill('100.00');
    await expect(page.getByLabel('Find by mobile number')).toHaveValue('');
    await page.getByRole('button', { name: 'Go to payment', exact: true }).click();
    expect(seen.filter((a) => a.includes(mine))).toEqual([]);
    // No lead was made by pressing it: the same number saved now is a new lead, not a joined one.
    await page.goto('/crm/walk-in');
    await number(page).fill(mine);
    await page.getByRole('button', { name: 'Save the visit' }).click();
    await expect(page).toHaveURL(/\/crm\/leads\/[0-9a-f-]{36}$/);
    await expect(page.getByText('That number already has a lead')).toHaveCount(0);
  });

  test('a past follow-up day is refused before anything is saved, and one left hidden is not sent (D-077)', async ({ page }) => {
    const mine = phone();
    await page.goto('/crm/walk-in');
    await number(page).fill(mine);
    await page.getByLabel('Follow up on').fill('2020-01-01');
    await page.getByRole('button', { name: 'Save the visit' }).click();
    await expect(page.getByText('Choose today or a later day for the follow-up.')).toBeVisible();
    await page.getByLabel('Just looking').check();
    await page.getByRole('button', { name: 'Save the visit' }).click();
    await expect(page).toHaveURL(/\/crm\/leads\/[0-9a-f-]{36}$/);
    // A new lead, so the refused press saved nothing.
    await expect(page.getByText('That number already has a lead')).toHaveCount(0);
    // Every new lead is due today; the hidden past day did not replace that.
    expect(await leadOf(page)).toMatchObject({ followUpOn: indiaDate(new Date()) });
  });

  test.describe('an id that cannot be read', () => {
    test.use({ expectedStatuses: [403, 404] });
    test('a customer id this person cannot open starts a blank bill and says so', async ({ page }) => {
      await page.goto(`/sales/quick-bill?party=${randomUUID()}`);
      await expect(page.getByText('That customer couldn’t be opened, so this bill starts blank.')).toBeVisible();
    });

    test('a new number is saved once, and the same number joins that lead instead of making another', async ({ page }) => {
      const mine = phone();
      await page.goto('/crm/walk-in');
      await number(page).fill(mine);
      await expect(page.getByText('No customer has this number.')).toBeVisible();
      await page.getByLabel('Name', { exact: true }).fill(`Walk-in new ${u}`);
      await page.getByLabel('What are they interested in?').fill('A scooter for the commute');
      await page.getByRole('button', { name: 'Save the visit' }).click();
      await expect(page).toHaveURL(/\/crm\/leads\/[0-9a-f-]{36}$/);
      const lead = page.url();
      await expect(page.getByText('A scooter for the commute')).toBeVisible();
      await page.goto('/crm/walk-in');
      await number(page).fill(mine);
      await page.getByRole('button', { name: 'Save the visit' }).click();
      await expect(page).toHaveURL(lead);
    });

    test.describe('the customer check fails', () => {
      test.use({ expectedStatuses: [500] });
      test('a failed customer check says so, and never reads as "no such customer"', async ({ page }) => {
        await page.route('**/api/parties/find', (route) => route.fulfill({ status: 500, contentType: 'application/json',
          body: JSON.stringify({ code: 'internal', message: 'Something went wrong.', issues: [] }) }));
        await page.goto('/crm/walk-in');
        await number(page).fill(phone());
        await expect(page.getByRole('alert').filter({ hasText: 'Couldn’t check whether this number is a customer' })).toBeVisible();
        await expect(page.getByText('No customer has this number.')).toHaveCount(0);
      });
    });
  });

  // The save path (auditor-3 on #735): each outcome, a joined enquiry that opens and one that doesn't, and a second step that fails.
  test.describe('each outcome is saved on the lead', () => {
    test('interested: the note and the follow-up date', async ({ page }) => {
      await fillVisit(page, phone(), 'Interested: follow up later');
      await page.getByLabel('Follow up on').fill('2031-03-05');
      await page.getByRole('button', { name: 'Save the visit' }).click();
      await expect(page).toHaveURL(/\/crm\/leads\/[0-9a-f-]{36}$/);
      expect(await leadOf(page)).toMatchObject({ stage: 'new', followUpOn: '2031-03-05', modelWanted: NOTE });
    });

    test('just looking: the note, still a new lead', async ({ page }) => {
      await fillVisit(page, phone(), 'Just looking');
      await page.getByRole('button', { name: 'Save the visit' }).click();
      await expect(page).toHaveURL(/\/crm\/leads\/[0-9a-f-]{36}$/);
      expect(await leadOf(page)).toMatchObject({ stage: 'new', modelWanted: NOTE });
    });

    test('not buying: lost, with the reason chosen', async ({ page }) => {
      await fillVisit(page, phone(), 'Not buying');
      await page.getByRole('button', { name: 'Save the visit' }).click();
      // The reason is asked for first.
      await expect(page.getByText('Choose why it was lost')).toBeVisible();
      await page.getByLabel('Why it was lost').selectOption(reasonId);
      await page.getByRole('button', { name: 'Save the visit' }).click();
      await expect(page).toHaveURL(/\/crm\/leads\/[0-9a-f-]{36}$/);
      expect(await leadOf(page)).toMatchObject({ stage: 'lost', lostReasonId: reasonId, modelWanted: NOTE });
    });
  });

  test('an enquiry you can open: the visit joins it and its page opens', async ({ page }) => {
    const mine = phone();
    await fillVisit(page, mine, 'Just looking');
    await page.getByRole('button', { name: 'Save the visit' }).click();
    await expect(page).toHaveURL(/\/crm\/leads\/[0-9a-f-]{36}$/);
    const first = page.url();
    await fillVisit(page, mine, 'Interested: follow up later');
    await page.getByRole('button', { name: 'Save the visit' }).click();
    await expect(page).toHaveURL(first);
  });

  test.describe('a failed second step', () => {
    test.use({ expectedStatuses: [500] });
    test('a second step that fails is retried without capturing the number again', async ({ page }) => {
      let posts = 0;
      let patches = 0;
      await page.route('**/api/leads', (route) => { if (route.request().method() === 'POST') posts += 1; return route.fallback(); });
      await page.route('**/api/leads/*', (route) => {
        if (route.request().method() !== 'PATCH') return route.fallback();
        patches += 1;
        return patches === 1 ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'internal', message: 'Something went wrong.', issues: [] }) }) : route.fallback();
      });
      await fillVisit(page, phone(), 'Just looking');
      await page.getByRole('button', { name: 'Save the visit' }).click();
      await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toBeVisible();
      await expect(page).toHaveURL(/\/crm\/walk-in$/);
      await page.getByRole('button', { name: 'Save the visit' }).click();
      await expect(page).toHaveURL(/\/crm\/leads\/[0-9a-f-]{36}$/);
      expect(posts).toBe(1);
      expect(await leadOf(page)).toMatchObject({ modelWanted: NOTE });
    });

    test('after a failed second step, another number says the first one was kept', async ({ page }) => {
      let patches = 0;
      await page.route('**/api/leads/*', (route) => {
        if (route.request().method() !== 'PATCH') return route.fallback();
        patches += 1;
        return patches <= 3 ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'internal', message: 'Something went wrong.', issues: [] }) }) : route.fallback();
      });
      const first = phone();
      await fillVisit(page, first, 'Just looking');
      await page.getByRole('button', { name: 'Save the visit' }).click();
      await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toBeVisible();
      await number(page).fill(phone());
      await page.getByRole('button', { name: 'Save the visit' }).click();
      // Nothing is saved for the new number yet: the first number's enquiry is said to be kept, and a second save goes on.
      await expect(page.getByRole('status').filter({ hasText: `The visit for ${first}` })).toBeVisible();
      await expect(page).toHaveURL(/\/crm\/walk-in$/);
      await page.getByRole('button', { name: 'Save the visit' }).click();
      await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toBeVisible();
      // A third number after a second failure: both earlier numbers are named.
      const second = await number(page).inputValue();
      await number(page).fill(phone());
      await page.getByRole('button', { name: 'Save the visit' }).click();
      await expect(page.getByRole('status').filter({ hasText: `The visit for ${first}` })).toBeVisible();
      await expect(page.getByRole('status').filter({ hasText: `The visit for ${second}` })).toBeVisible();
    });
  });

});

test.describe('someone who cannot open the enquiry', () => {
  test.use({ storageState: stateFor(BLIND) });

  // Seeded here, not above: a sign-in made in a hook carries the session state of the group it runs for, and the admin's would end.
  test.beforeAll(async ({ baseURL }) => {
    await seedRole(BLIND, 'E2E walk-in without leads:read', ['session:read', 'leads:write']);
    writeFileSync(stateFor(BLIND), JSON.stringify({ cookies: [], origins: [] }));
    const person = await apiSignIn(baseURL!, (await seedPerson(BLIND)).email);
    await person.storageState({ path: stateFor(BLIND) });
    await person.dispose();
  });

  test('is told what was not kept, keeps what they typed, and is not offered Buying now', async ({ page, browser, baseURL }) => {
    const mine = phone();
    // The lead's owner is another person, who is told of the join: the admin's bell must not fill up for later specs' accessibility checks.
    const owner = await browser.newContext({ storageState: stateFor('sales'), baseURL: baseURL! });
    try {
      const made = await owner.request.post('/api/leads', { headers: { 'idempotency-key': randomUUID(), origin: `http://127.0.0.1:${process.env['E2E_WEB_PORT'] ?? 3100}` },
        data: { phone: mine, source: 'manual' } });
      expect(made.status(), await made.text()).toBe(200);
    } finally {
      await owner.close();
    }
    await fillVisit(page, mine, 'Interested: follow up later');
    await expect(page.getByLabel('Buying now: open the quick bill')).toBeDisabled();
    await expect(page.getByText('You can’t bill here. Ask someone who can bill at the counter.').first()).toBeVisible();
    await page.getByLabel('Follow up on').fill('2031-03-05');
    await page.getByRole('button', { name: 'Save the visit' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'isn’t yours to open' })).toBeVisible();
    await expect(page).toHaveURL(/\/crm\/walk-in$/);
    await expect(page.getByLabel('What are they interested in?')).toHaveValue(NOTE);
    await expect(page.getByLabel('Follow up on')).toHaveValue('2031-03-05');
    await expect(page.getByRole('heading', { name: 'Walk-in', level: 1 })).toBeFocused();
  });
});
