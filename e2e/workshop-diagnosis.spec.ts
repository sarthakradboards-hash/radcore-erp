// RAD-183 (ADR-011, M6-W4): a job is diagnosed: its checklist ticked, parts picked from the catalog (those fitting the
// model first, all one click away, no price shown), and the diagnosis submitted; and a job that can't be fixed goes to
// ready as unrepaired. The catalog (type, checklist, model, parts) is seeded through W11's setup routes, new each run; the
// jobs are taken in through the desk screen, as W1's spec does.
import { randomBytes, randomUUID } from 'node:crypto';
import { indiaDate } from '@radcore/lib-common';
import type { APIRequestContext, Page } from '@playwright/test';
import pg from 'pg';
import { expect, expectAccessible, test } from './fixtures.ts';
import { inMore, more } from './more.ts';
import { apiSignIn, seedPerson } from './people.ts';
import { openYearFor } from './seed-stock.ts';

const R = randomUUID().slice(0, 6).toUpperCase();
const SEED_URL = process.env['E2E_SEED_DATABASE_URL'] ?? 'postgres://radcore@127.0.0.1:5432/radcore_e2e';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
let api: APIRequestContext;
// Saving the job before its photo and signatures are checked answers 422 not_ready; the save is retried.
// 409: the customer answers a version the desk has since revised.
test.use({ expectedStatuses: [404, 409, 422] });

async function send<T>(method: 'post' | 'put', url: string, data: unknown): Promise<T> {
  const r = await api[method](`/api${url}`, { headers: { 'idempotency-key': randomUUID() }, data });
  expect(r.status(), await r.text()).toBe(200);
  return (await r.json()) as T;
}

test.beforeAll(async ({ baseURL }) => {
  api = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `E2E Diagnosis ${R}` })).email);
  const { id: categoryId } = await send<{ id: string }>('post', '/item-categories', { name: `E2E diagnosis ${R}` });
  // An HSN of this run's own, at 18%, so the amount to pay on the tracking page is known.
  const hsn = `8714${String(randomBytes(2).readUInt16BE() % 10000).padStart(4, '0')}`;
  await send('put', '/gst/rates', { hsn, effectiveFrom: '2025-04-01', rate: '18', source: 'E2E', note: null, reason: 'E2E' });
  const item = async (sku: string, name: string) => (await send<{ id: string }>('post', '/items', { sku: `E2E-${R}-${sku}`, name: `${name} ${R}`, categoryId,
    hsn, unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: null })).id;
  const { id: typeId } = await send<{ id: string }>('post', '/service/product-types', { name: `E2E diag type ${R}` });
  await send('put', `/service/product-types/${typeId}/checklist`, { items: ['Battery', 'Motor'] });
  const model = await item('M1', 'E2E model');
  const other = await item('M2', 'E2E other model');
  await send('put', `/service/models/${model}`, { productTypeId: typeId, warrantyMonths: 12 });
  await send('put', `/service/models/${other}`, { productTypeId: typeId, warrantyMonths: 12 });
  const part = async (sku: string, name: string, fits: string[]) => send('put', `/service/parts/${await item(sku, name)}`,
    { productTypeId: typeId, warrantyMonths: 6, active: true, fits });
  await part('P1', 'E2E fitting part', [model]);
  await part('P2', 'E2E other part', [other]);
});
test.afterAll(async () => { await api?.dispose(); });
test.beforeEach(async ({ page }) => { await page.context().addCookies((await api.storageState()).cookies); });

/** Takes a device of the model in at the desk (a new customer each time) and opens its job card. */
async function takeIn(page: Page, issue: string): Promise<string> {
  await page.goto('/workshop/intake');
  await page.getByLabel('Mobile number').fill(`9${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`);
  await page.getByRole('button', { name: 'Find customer' }).click();
  await page.getByLabel('Name', { exact: true }).fill(`Ravi ${R}`);
  await page.getByLabel('Model', { exact: true }).selectOption({ label: `E2E model ${R}` });
  await page.getByLabel('Serial number').fill(`SN-${randomUUID().slice(0, 6)}`);
  await page.getByLabel('What is wrong with it').fill(issue);
  await page.getByLabel('Add a photo').setInputFiles({ name: 'device.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByText('1 of 3 added')).toBeVisible();
  for (const who of ['Customer’s signature', 'Receiver’s signature']) {
    const group = page.getByRole('group', { name: who });
    const pad = group.getByRole('img', { name: who });
    // Drawn again if it wasn't taken: a stroke that misses a pad which has just moved sends nothing (seen in CI).
    // "Signature accepted." shows only once the upload is confirmed.
    await expect(async () => {
      await pad.scrollIntoViewIfNeeded();
      const box = (await pad.boundingBox())!;
      await page.mouse.move(box.x + 20, box.y + 40);
      await page.mouse.down();
      await page.mouse.move(box.x + 160, box.y + 120, { steps: 6 });
      await page.mouse.up();
      await group.getByRole('button', { name: 'Accept signature' }).click();
      await expect(group.getByText('Signature accepted.')).toBeVisible({ timeout: 5000 });
    }).toPass();
  }
  await expect(async () => {
    await page.getByRole('button', { name: 'Save and number the job' }).click();
    await expect(page.locator('#main').getByRole('status').filter({ hasText: /Taken in as S\d{3,}/ })).toBeVisible({ timeout: 4000 });
  }).toPass({ timeout: 60_000 });
  const number = /S\d{3,}/.exec(await page.locator('#main').getByRole('status').filter({ hasText: /Taken in as S\d{3,}/ }).innerText())?.[0] ?? '';
  await page.goto('/workshop/jobs');
  await page.getByRole('row').filter({ hasText: number }).getByRole('link', { name: number }).click();
  await expect(page.getByRole('heading', { level: 1, name: `Job ${number}` })).toBeVisible();
  return number;
}

test('a diagnosis with parts: checklist ticked, parts that fit, diagnosis submitted', async ({ page }) => {
  await takeIn(page, 'Wobbles at speed');
  await page.getByRole('tab', { name: 'Checklist' }).click();
  await expectAccessible(page);
  await page.getByRole('group', { name: 'Battery' }).getByLabel('OK', { exact: true }).check();
  await page.getByRole('group', { name: 'Motor' }).getByLabel('Not OK').check();
  await page.getByRole('button', { name: 'Save checklist' }).click();
  await expect(page.getByRole('group', { name: 'Motor' }).getByLabel('Not OK')).toBeChecked();

  await page.getByRole('tab', { name: 'Parts' }).click();
  await expectAccessible(page);
  // Only the part that fits the model, no price anywhere; the rest one click away.
  await expect(page.getByText(`E2E fitting part ${R}`)).toBeVisible();
  await expect(page.getByText(`E2E other part ${R}`)).toBeHidden();
  await expect(page.getByText(/₹/)).toBeHidden();
  await page.getByRole('button', { name: 'Show all parts of this type' }).click();
  await expect(page.getByText(`E2E other part ${R}`)).toBeVisible();
  await page.getByLabel(`Quantity of E2E fitting part ${R}`).fill('2');
  // A typed count is still there after another tab (RAD-278).
  await page.getByRole('tab', { name: 'Diagnosis' }).click();
  await page.getByRole('tab', { name: 'Parts' }).click();
  await expect(page.getByLabel(`Quantity of E2E fitting part ${R}`)).toHaveValue('2');
  await expect(page.getByText('Not saved yet')).toBeVisible();
  await page.getByLabel(`Quantity of E2E fitting part ${R}`).press('Enter');
  await expect(page.getByRole('heading', { name: 'Parts picked' }).locator('xpath=following-sibling::ul[1]')).toContainText('× 2');

  await page.getByRole('tab', { name: 'Diagnosis' }).click();
  await expect(page.getByRole('button', { name: 'Submit diagnosis' })).toBeVisible();
  await page.getByRole('button', { name: 'Submit diagnosis' }).click();
  await expect(page.getByText('Write the diagnosis')).toBeVisible();
  await page.getByRole('textbox', { name: 'Diagnosis', exact: true }).fill('Motor worn; needs the fitting part');
  await page.getByRole('button', { name: 'Submit diagnosis' }).click();
  // The estimate is what comes next, so its tab opens (W6); the diagnosis stays on its own.
  await expect(page.getByRole('tab', { name: 'Estimate' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'Diagnosis' }).click();
  await expect(page.getByText(/Diagnosed on/)).toBeVisible();
  await expect(page.getByText('Motor worn; needs the fitting part')).toBeVisible();
  // The job moved on to Estimate: the diagnosis is done.
  await expect(page.getByText('Estimate', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Submit diagnosis' })).toBeHidden();
  await page.getByRole('tab', { name: 'Parts' }).click();
  // More work found can still add parts while the job awaits its quote.
  await expect(page.getByRole('button', { name: 'Show all parts of this type' })).toBeVisible();
});

test('a job that can’t be fixed goes to ready, not repaired', async ({ page }) => {
  await takeIn(page, 'Frame cracked');
  await page.getByRole('tab', { name: 'Diagnosis' }).click();
  await page.getByRole('button', { name: 'Can’t be fixed' }).click();
  const dialog = page.getByRole('dialog', { name: 'Can’t be fixed' });
  await dialog.getByRole('button', { name: 'Can’t be fixed' }).click();
  await expect(dialog.getByText('Say why, in your own words')).toBeVisible();
  await dialog.getByLabel('Why it can’t be fixed').fill('Frame cracked beyond repair');
  await dialog.getByRole('button', { name: 'Can’t be fixed' }).click();
  await expect(page.getByText('Marked as can’t be fixed: ready for pickup, nothing to pay.').first()).toBeVisible();
  await expect(page.getByText('Ready', { exact: true }).first()).toBeVisible();
  await page.getByRole('tab', { name: 'History' }).click();
  await expect(page.getByText(/Frame cracked beyond repair/)).toBeVisible();
});

// RAD-187 (M6-W8): the steps around hand-back, each with its reason where one is asked.
test('hand back unrepaired, reopen, cancel and reopen again', async ({ page }) => {
  await openYearFor(indiaDate(new Date())); // the hand-back's document needs the year open; do not rely on another spec
  await takeIn(page, 'Frame cracked');
  await page.getByRole('tab', { name: 'Diagnosis' }).click();
  await page.getByRole('button', { name: 'Can’t be fixed' }).click();
  const why = page.getByRole('dialog', { name: 'Can’t be fixed' });
  await why.getByLabel('Why it can’t be fixed').fill('Frame cracked beyond repair');
  await why.getByRole('button', { name: 'Can’t be fixed' }).click();
  await expect(page.getByText('Marked as can’t be fixed: ready for pickup, nothing to pay.').first()).toBeVisible();
  await page.getByRole('button', { name: 'Hand back unrepaired' }).click();
  await page.getByRole('dialog', { name: 'Hand back unrepaired' }).getByRole('button', { name: 'Hand back' }).click();
  await expect(page.getByText('Handed back unrepaired.').first()).toBeVisible();
  const ask = async (open: string, submit: string, said: string) => {
    await inMore(page, open);
    const d = page.getByRole('dialog', { name: open });
    await d.getByLabel('Reason').fill('The customer changed their mind');
    await d.getByRole('button', { name: submit }).click();
    await expect(page.getByText(said).first()).toBeVisible();
  };
  await ask('Reopen job', 'Reopen', 'Job reopened.');
  await ask('Cancel job', 'Cancel job', 'Job cancelled.');
  await ask('Reopen job', 'Reopen', 'Job reopened.');
  await more(page).click();
  await expect(page.getByRole('menuitem', { name: 'Cancel job' })).toBeVisible();
});

// RAD-184 (M6-W5): the service head prices a diagnosed job, sends the estimate, revises it, and records the customer's answer.
/** Takes a job in, picks a part and submits the diagnosis, so it waits in quote; opens its Estimate tab. */
async function toEstimate(page: Page, issue: string) {
  await takeIn(page, issue);
  await page.getByRole('tab', { name: 'Parts' }).click();
  await page.getByLabel(`Quantity of E2E fitting part ${R}`).fill('2');
  await page.getByLabel(`Quantity of E2E fitting part ${R}`).press('Enter');
  await expect(page.getByRole('heading', { name: 'Parts picked' }).locator('xpath=following-sibling::ul[1]')).toContainText('× 2');
  await page.getByRole('tab', { name: 'Diagnosis' }).click();
  await page.getByRole('textbox', { name: 'Diagnosis', exact: true }).fill('Motor worn');
  await page.getByRole('button', { name: 'Submit diagnosis' }).click();
  await expect(page.getByRole('tab', { name: 'Estimate' })).toHaveAttribute('aria-selected', 'true');
}

test('an estimate is priced, sent, revised and approved by phone', async ({ page }) => {
  await toEstimate(page, 'Estimate wobble');
  await expectAccessible(page);
  // A comma that doesn't group digits is refused at the line's own box, nothing sent.
  const rate = page.getByLabel(`Rate of E2E fitting part ${R}`);
  await rate.fill('1,50');
  await page.getByRole('button', { name: 'Send estimate' }).click();
  await expect(rate).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText('Enter a price in rupees')).toBeVisible();
  await rate.fill('1,500'); // grouped digits are taken, as in every amount box: two parts at 1,500
  await expect(page.getByText('₹3,000.00').first()).toBeVisible();
  await rate.fill('150');
  // Pressed with no service chosen, the button says what is missing and the box takes the focus.
  await page.getByRole('button', { name: 'Add service line' }).click();
  await expect(page.getByText('Pick a service from the list.')).toBeVisible();
  await expect(page.getByLabel('Add a service')).toBeFocused();
  await page.getByLabel('Add a service').selectOption({ label: 'Service charge' });
  await page.getByRole('button', { name: 'Add service line' }).click();
  await page.getByLabel('Rate of Service charge').fill('300');
  await page.getByRole('button', { name: 'Send estimate' }).click();
  await expect(page.getByText('Version 1 sent: waiting for the customer.')).toBeVisible();
  await expect(page.getByText('Total ₹600.00 before GST')).toBeVisible();
  // Sent is frozen: revising opens a new version.
  await page.getByRole('button', { name: 'Revise estimate' }).click();
  await expect(page.getByText('Estimate version 2, being priced.')).toBeVisible();
  await page.getByRole('button', { name: 'Send estimate' }).click();
  await expect(page.getByText('Version 2 sent: waiting for the customer.')).toBeVisible();
  await page.getByLabel('How the answer came').selectOption('phone');
  await page.getByLabel('Answer', { exact: true }).selectOption('approved');
  await page.getByRole('button', { name: 'Record answer' }).click();
  await expect(page.getByText('Answered by phone')).toBeVisible();
  await expect(page.getByText('Repair', { exact: true }).first()).toBeVisible();
});

test('a declined estimate sends the job to ready, not repaired', async ({ page }) => {
  await toEstimate(page, 'Estimate decline');
  // With every line taken off, Send says why it can't go (nothing is saved, so a reload brings the part back).
  await page.getByRole('button', { name: `Remove E2E fitting part ${R}` }).click();
  await page.getByRole('button', { name: 'Send estimate' }).click();
  await expect(page.getByText('Price at least one line before sending.')).toBeVisible();
  await page.reload();
  await page.getByRole('tab', { name: 'Estimate' }).click();
  await page.getByLabel(`Rate of E2E fitting part ${R}`).fill('150');
  // The first estimate: the save goes through, the send fails after the tab has redrawn for the new version, and it still says so.
  const sending = '**/jobs/*/estimate/send';
  await page.route(sending, async (route) => {
    await expect(page.getByText('Estimate version 1, being priced.')).toBeVisible();
    await route.abort('aborted');
  });
  await page.getByRole('button', { name: 'Send estimate' }).click();
  await expect(page.getByText('That could not be saved. Try again.')).toBeVisible();
  await page.unroute(sending);
  await page.getByRole('button', { name: 'Send estimate' }).click();
  await expect(page.getByText('Version 1 sent: waiting for the customer.')).toBeVisible();
  await page.getByLabel('Answer', { exact: true }).selectOption('declined');
  await page.getByRole('button', { name: 'Record answer' }).click();
  await expect(page.getByText('Say why it was declined')).toBeVisible();
  await page.getByLabel('Reason (needed when declined)').fill('Too dear');
  await page.getByRole('button', { name: 'Record answer' }).click();
  await expect(page.getByText('Answered by phone')).toBeVisible();
  await expect(page.getByText('Ready', { exact: true }).first()).toBeVisible();
});

// RAD-185 (M6-W6): a part is ordered mid-repair and the job waits for it, flagged late on the queue; receiving it sends the job back to repair.
test('a part is ordered, the job waits, and receiving it resumes the repair', async ({ page }) => {
  await toEstimate(page, 'Part on order');
  await page.getByLabel(`Rate of E2E fitting part ${R}`).fill('150');
  await page.getByRole('button', { name: 'Send estimate' }).click();
  await expect(page.getByText('Version 1 sent: waiting for the customer.')).toBeVisible();
  await page.getByRole('button', { name: 'Record answer' }).click();
  await expect(page.getByText('Repair', { exact: true }).first()).toBeVisible();

  await page.getByRole('tab', { name: 'Parts' }).click();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Needs ordering' }).click();
  // Half an expected date is refused, not ordered with no date (RAD-277).
  await page.getByLabel('Expected on').pressSequentially('1');
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Expected on')).toHaveAccessibleDescription('Type the whole date, or leave the box empty.');
  await page.getByLabel('Expected on').fill('');
  await page.getByRole('combobox', { name: /^Part/ }).selectOption({ label: `E2E fitting part ${R} (E2E-${R}-P1)` });
  await page.getByLabel('How many').fill('1');
  // A date long past, so the order is late as soon as it is made.
  await page.getByLabel('Expected on').fill('2026-01-01');
  await page.getByRole('button', { name: 'Place order' }).click();
  await expect(page.getByText('Waiting for parts', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/on order, expected .*, late/)).toBeVisible();

  // The queue lists the job under "Blocked on parts", late.
  await page.goto('/workshop/jobs');
  await expect(page.getByRole('table', { name: 'Blocked on parts' })).toContainText('(late)');
  await page.goBack();
  await page.getByRole('tab', { name: 'Parts' }).click();
  await page.getByRole('button', { name: `Mark E2E fitting part ${R} received` }).click();
  await expect(page.getByText('Repair', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/received/)).toBeVisible();
});

test('the customer opens the tracking link, sees the estimate and declines it', async ({ page }) => {
  await toEstimate(page, 'Estimate link');
  await page.getByLabel(`Rate of E2E fitting part ${R}`).fill('150');
  await page.getByRole('button', { name: 'Send estimate' }).click();
  await expect(page.getByText('Version 1 sent: waiting for the customer.')).toBeVisible();
  await page.getByRole('button', { name: 'Make a tracking link' }).click();
  const address = await page.getByLabel('Tracking link').inputValue();
  // Wide enough to read the address.
  expect((await page.getByLabel('Tracking link').boundingBox())!.width).toBeGreaterThan(400);
  // The Copy button keeps its own width, not the row's.
  expect((await page.getByRole('button', { name: 'Copy', exact: true }).boundingBox())!.width).toBeLessThan(200);
  expect(address).toContain('/l/job#token=');
  // The link is shown once, so it is copied with one press.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => undefined);
  await page.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
  const job = page.url();
  await page.goto(address);
  await expect(page.getByText('Your estimate is ready')).toBeVisible();
  await expect(page.getByText('Total ₹300.00 before GST')).toBeVisible();
  await expect(page.getByLabel('Your name')).toBeVisible();
  await expect(page).toHaveTitle(/· Radboards$/);
  // "Estimate" is printed once: the heading; the table's caption is for screen readers.
  await expect(page.locator('caption.visually-hidden').filter({ hasText: 'Estimate' })).toHaveCount(1);
  await expectAccessible(page);
  // A narrow phone: nothing pushes the page wider than the screen.
  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Decline the estimate' }).click();
  await page.getByLabel('Why you are declining').fill('Too dear');
  await page.getByRole('button', { name: 'Decline the estimate' }).click();
  await expect(page.getByText('We have noted that you declined')).toBeVisible();
  await expect(page.getByText('We have noted that you declined')).toBeFocused();
  await expect(page.getByText('ready to collect. It was not repaired')).toBeVisible();
  await page.goto(job);
  await expect(page.getByText('Ready', { exact: true }).first()).toBeVisible();
});

test('the customer approves the estimate from the link with a typed name, a tick and a drawn signature', async ({ page }) => {
  await toEstimate(page, 'Estimate approve');
  await page.getByLabel(`Rate of E2E fitting part ${R}`).fill('150');
  await page.getByRole('button', { name: 'Send estimate' }).click();
  await expect(page.getByText('Version 1 sent: waiting for the customer.')).toBeVisible();
  await page.getByRole('button', { name: 'Make a tracking link' }).click();
  const address = await page.getByLabel('Tracking link').inputValue();
  const job = page.url();
  await page.goto(address);
  await page.getByLabel('Your name').fill('Asha Customer');
  await page.getByRole('button', { name: 'Approve the estimate' }).click();
  await expect(page.getByText('Tick the box to approve.')).toBeVisible();
  await page.getByLabel('I approve this estimate').check();
  await page.getByRole('button', { name: 'Approve the estimate' }).click();
  await expect(page.getByText('Draw your signature and press “Add signature” before approving.')).toBeVisible();
  // A narrow phone: the pad shrinks with the page.
  await page.setViewportSize({ width: 320, height: 800 });
  const pad = page.getByRole('application', { name: 'Your signature' });
  expect((await pad.boundingBox())!.width).toBeLessThanOrEqual(320);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // The keyboard alone can sign: the pad takes focus and the arrow keys draw.
  await pad.focus();
  for (const key of ['ArrowRight', 'ArrowDown', 'ArrowRight', 'ArrowUp']) await page.keyboard.press(key);
  await page.getByRole('button', { name: 'Add signature' }).click();
  await expect(page.getByText('Signature added.')).toBeVisible();
  await expectAccessible(page);
  // Refused as not ready until the worker has checked the file: pressed again, as a customer would.
  await expect(async () => {
    await page.getByRole('button', { name: 'Approve the estimate' }).click();
    await expect(page.getByText('We have noted your approval')).toBeVisible({ timeout: 2000 });
  }).toPass();
  await page.goto(job);
  await expect(page.getByText('Repair', { exact: true }).first()).toBeVisible();
});

test('the customer is told the estimate changed, and still sees why once the new one has loaded', async ({ page }) => {
  await toEstimate(page, 'Estimate moved');
  const rate = page.getByLabel(`Rate of E2E fitting part ${R}`);
  await rate.fill('150');
  await page.getByRole('button', { name: 'Send estimate' }).click();
  await expect(page.getByText('Version 1 sent: waiting for the customer.')).toBeVisible();
  await page.getByRole('button', { name: 'Make a tracking link' }).click();
  const customer = await page.context().newPage();
  await customer.goto(await page.getByLabel('Tracking link').inputValue());
  await expect(customer.getByText('Total ₹300.00 before GST')).toBeVisible();
  const revise = async (version: number, to: string) => {
    await page.getByRole('button', { name: 'Revise estimate' }).click();
    await rate.fill(to);
    await page.getByRole('button', { name: 'Send estimate' }).click();
    await expect(page.getByText(`Version ${version} sent: waiting for the customer.`)).toBeVisible();
  };
  const moved = customer.getByText('This estimate has changed. The latest is shown below.');
  // Adding the signature to the old version.
  await revise(2, '175');
  await customer.getByRole('application', { name: 'Your signature' }).press('ArrowRight');
  await customer.getByRole('button', { name: 'Add signature' }).click();
  await expect(customer.getByText('Total ₹350.00 before GST')).toBeVisible();
  await expect(moved).toBeVisible();
  // Approving the old version.
  await revise(3, '200');
  // Drawing again takes the signature's own message away, so what is seen next is the approval's.
  await customer.getByRole('application', { name: 'Your signature' }).press('ArrowRight');
  await expect(moved).toHaveCount(0);
  await customer.getByLabel('Your name').fill('Asha Customer');
  await customer.getByLabel('I approve this estimate').check();
  await customer.getByRole('button', { name: 'Approve the estimate' }).click();
  await expect(customer.getByText('Total ₹400.00 before GST')).toBeVisible();
  await expect(moved).toBeVisible();
});

test('the customer sees the job and its receipt, and adds a picture while it awaits diagnosis', async ({ page }) => {
  await takeIn(page, 'Tracking wobble');
  await page.getByRole('button', { name: 'Make a tracking link' }).click();
  const address = await page.getByLabel('Tracking link').inputValue();
  await page.goto(address);
  await expect(page.getByText('We are checking your device.')).toBeVisible();
  await expect(page.getByText(`E2E model ${R}, received`)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Your documents' })).toBeVisible();
  await expect(page.getByText('Problem reported: Tracking wobble')).toBeVisible();
  // A narrow phone: nothing pushes the page wider than the screen.
  await page.setViewportSize({ width: 320, height: 800 });
  await page.getByLabel('Choose a picture to add').setInputFiles({ name: 'device.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByText('Your picture was added.')).toBeVisible();
  // The desk's own photo already holds one place.
  await expect(page.getByText('2 of 3 added')).toBeVisible();
  // Within its column, not only the screen: the input's own width differs with the system's fonts.
  expect(await page.getByLabel('Choose a picture to add').evaluate((e) => e.getBoundingClientRect().width <= e.parentElement!.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expectAccessible(page);
});

test('the customer sees no estimate until it is sent, and a link that does not work says so', async ({ page }) => {
  await toEstimate(page, 'Estimate hidden');
  await page.getByLabel(`Rate of E2E fitting part ${R}`).fill('150');
  await page.getByRole('button', { name: 'Make a tracking link' }).click();
  const address = await page.getByLabel('Tracking link').inputValue();
  // Priced but not sent: the status says it is being prepared, and no estimate, answer form or picture upload is there.
  await page.goto(address);
  await expect(page.getByText('We are preparing your estimate.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Estimate', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Your name')).toHaveCount(0);
  await expect(page.getByLabel('Choose a picture to add')).toHaveCount(0);
  // A link that is revoked, expired or made up gets the one answer.
  await page.goto('/l/job#token=' + 'x'.repeat(43));
  await expect(page.getByText('This link doesn’t work')).toBeVisible();
});

test('the amount to pay when the device is ready is the bill’s, GST and all', async ({ page }) => {
  const issue = `Amount due ${R}`;
  await toEstimate(page, issue);
  // A picked part that is off the lines is offered, and the keyboard follows it onto its new line.
  await page.getByRole('button', { name: `Remove E2E fitting part ${R}` }).click();
  await page.getByRole('button', { name: `Add part: E2E fitting part ${R}` }).click();
  await expect(page.getByLabel(`Rate of E2E fitting part ${R}`)).toBeFocused();
  await page.getByLabel(`Rate of E2E fitting part ${R}`).fill('125');
  await page.getByRole('button', { name: 'Send estimate' }).click();
  await expect(page.getByText('Total ₹250.00 before GST')).toBeVisible();
  await expect(page.getByText('Total with GST ₹295.00')).toBeVisible();
  // No price list holds the part: staff are told before billing asks (W11).
  await expect(page.getByText('No list price: billing this job will need approval.')).toBeVisible();
  await page.getByLabel('How the answer came').selectOption('phone');
  await page.getByLabel('Answer', { exact: true }).selectOption('approved');
  const answered = page.waitForResponse((r) => r.url().endsWith('/estimate/answer') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Record answer' }).click();
  await answered;
  // Ready without the repair: fitting the part needs places and stock, which service-flow.spec.ts walks; here only the amount is read.
  const su = new pg.Pool({ connectionString: SEED_URL, max: 1 });
  try {
    await su.query(`with p as (select set_config('app.principal', 'system:e2e-seed', true))
      update radcore.jobs set status = 'ready', outcome = 'repaired' from p where issue = $1`, [issue]);
  } finally { await su.end(); }
  await page.reload();
  const job = page.url();
  await page.getByRole('button', { name: 'Make a tracking link' }).click();
  await page.goto(await page.getByLabel('Tracking link').inputValue());
  // 250 plus 18% GST.
  await expect(page.getByText('Amount to pay when you collect: ₹295.00')).toBeVisible();
  // At ready with its part unfitted, the job says so, offers no invoice, and goes back to repair (W1).
  await page.goto(job);
  await expect(page.getByText(`These parts on the estimate aren’t fitted: E2E fitting part ${R}.`)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create invoice' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Not ready: back to repair' }).click();
  const back = page.getByRole('dialog', { name: 'Not ready: back to repair' });
  await back.getByLabel('Reason').fill('The part was never fitted');
  await back.getByRole('button', { name: 'Back to repair' }).click();
  await expect(page.getByRole('button', { name: 'Repair done' })).toBeDisabled();
});
