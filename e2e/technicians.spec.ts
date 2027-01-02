// RAD-182 (ADR-011 §5, M6-W3): jobs go round robin to the technicians set up for their product type; a technician sees
// only their own jobs, with an alarm that rings until "Got it" and no price, payment or contact in what the API sends;
// the service head reassigns with a reason, which moves the alarm. People, type, model and jobs are new each run.
import { randomBytes, randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { expect, test } from './fixtures.ts';
import { inMore, notOffered } from './more.ts';
import { apiSignIn, seedPerson, seedReadyFile } from './people.ts';

const R = randomUUID().slice(0, 6).toUpperCase();
const phone = () => `9${String(randomBytes(4).readUInt32BE() % 1_000_000_000).padStart(9, '0')}`;
let head: APIRequestContext;
let admin: APIRequestContext;
let alice: { api: APIRequestContext; id: string; name: string };
let bala: { api: APIRequestContext; id: string; name: string };
const jobs: { id: string; number: string }[] = [];
let waiting: { id: string; number: string };
let waitingToo: { id: string; number: string };

async function send<T>(api: APIRequestContext, method: 'post' | 'put', url: string, data: unknown): Promise<T> {
  const r = await api[method](`/api${url}`, { headers: { 'idempotency-key': randomUUID() }, data });
  expect(r.status(), await r.text()).toBe(200);
  return (await r.json()) as T;
}
const get = async <T>(api: APIRequestContext, url: string): Promise<T> => {
  const r = await api.get(`/api${url}`);
  expect(r.status(), await r.text()).toBe(200);
  return (await r.json()) as T;
};
type Setup = { technicians: { userId: string }[]; jobs: { id: string; technicianId: string | null }[] };

test.beforeAll(async ({ baseURL }) => {
  admin = await apiSignIn(baseURL!, (await seedPerson('admin', { name: `E2E Admin ${R}` })).email);
  head = await apiSignIn(baseURL!, (await seedPerson('service_head', { name: `E2E Head ${R}` })).email);
  const person = async (name: string) => {
    const p = await seedPerson('technician', { name: `${name} ${R}` });
    return { api: await apiSignIn(baseURL!, p.email), id: p.id, name: p.name };
  };
  alice = await person('Alice');
  bala = await person('Bala');
  const { id: categoryId } = await send<{ id: string }>(admin, 'post', '/item-categories', { name: `E2E scooters ${R}` });
  const { id: itemId } = await send<{ id: string }>(admin, 'post', '/items', { sku: `E2E-${R}-S`, name: `E2E scooter ${R}`, categoryId, hsn: '8711',
    unit: 'NOS', barcode: null, serialised: false, hasChassis: false, purchasePrice: null });
  const { id: typeId } = await send<{ id: string }>(head, 'post', '/service/product-types', { name: `E2E scooter type ${R}` });
  await send(head, 'put', `/service/models/${itemId}`, { productTypeId: typeId, warrantyMonths: 12 });
  // A job taken in before anyone is set up for the type waits unassigned.
  const intake = async () => send<{ id: string; number: string; technician: string | null }>(head, 'post', '/jobs', {
    partyId: null, customer: { phone: phone(), name: 'Asha Rao', email: null, pincode: '411001', city: 'Pune' }, itemId, modelText: null,
    productTypeId: null, serialNo: `SN-${randomBytes(4).toString('hex')}`, colour: null, issue: 'Will not start', note: null, itemsLeft: [],
    warranty: 'non_warranty', warrantyReason: null, photoIds: [], customerSignatureId: await seedReadyFile('job_signature'),
    receiverSignatureId: await seedReadyFile('job_signature'),
  });
  const unassigned = await intake();
  expect(unassigned.technician).toBeNull();
  waiting = unassigned;
  waitingToo = await intake();
  for (const t of [alice, bala]) await send(head, 'put', `/service/technicians/${t.id}`, { active: true, productTypeIds: [typeId] });
  for (let i = 0; i < 3; i++) jobs.push(await intake());
});
test.afterAll(async () => { await Promise.all([admin, head, alice?.api, bala?.api].map((a) => a?.dispose())); });

test('three jobs go round robin between the two technicians', async () => {
  const mine = (await get<Setup>(head, '/service/technicians')).jobs.filter((j) => jobs.some((x) => x.id === j.id));
  const owner = (n: number) => mine.find((j) => j.id === jobs[n]?.id)?.technicianId;
  expect(owner(0)).not.toBe(owner(1));
  expect(owner(2)).toBe(owner(0));
  expect([owner(0), owner(1)].sort()).toEqual([alice.id, bala.id].sort());
});

test('a technician sees only their own jobs, rings until Got it, and gets no price or contact', async ({ browser }) => {
  const owners = (await get<Setup>(head, '/service/technicians')).jobs;
  const first = jobs[0]!;
  const who = owners.find((j) => j.id === first.id)?.technicianId === alice.id ? alice : bala;
  const other = who === alice ? bala : alice;
  const otherJob = jobs.find((j) => owners.find((o) => o.id === j.id)?.technicianId === other.id)!;
  // The API itself: another technician's job is not found, and the queue holds no price, payment or contact.
  expect((await who.api.get(`/api/jobs/${otherJob.id}`)).status()).toBe(404);
  const queue = await get<{ jobs: { id: string }[] }>(who.api, '/jobs/queue');
  expect(queue.jobs.map((j) => j.id)).not.toContain(otherJob.id);
  expect(JSON.stringify(queue)).not.toMatch(/phone|email|price|rate|amount|paid|balance/i);
  const context = await browser.newContext();
  await context.addCookies((await who.api.storageState()).cookies);
  const page = await context.newPage();
  await page.goto('/service/my-jobs');
  await expect(page.getByRole('heading', { level: 1, name: 'My jobs' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: first.number })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: otherJob.number })).toHaveCount(0);
  const alarm = page.getByRole('alert').filter({ hasText: 'New job' });
  await expect(alarm).toContainText(first.number);
  // The alarm sits below the title, so it pushes nothing down.
  expect((await alarm.boundingBox())!.y).toBeGreaterThan((await page.getByRole('heading', { level: 1 }).boundingBox())!.y);
  await alarm.getByRole('button', { name: `Got it for job ${first.number}` }).click();
  await expect(alarm.getByText(new RegExp(`Job ${first.number},`))).toHaveCount(0);
  expect((await get<{ jobs: { id: string }[] }>(who.api, '/jobs/alarm')).jobs.map((j) => j.id)).not.toContain(first.id);
  await context.close();
});

test('the service head reassigns a job with a reason, and the alarm moves to the new technician', async ({ browser }) => {
  const job = jobs[1]!;
  const owners = (await get<Setup>(head, '/service/technicians')).jobs;
  const from = owners.find((j) => j.id === job.id)?.technicianId === alice.id ? alice : bala;
  const to = from === alice ? bala : alice;
  expect((await get<{ jobs: { id: string }[] }>(from.api, '/jobs/alarm')).jobs.map((j) => j.id)).toContain(job.id);
  const context = await browser.newContext();
  await context.addCookies((await head.storageState()).cookies);
  const page = await context.newPage();
  await page.goto('/service/technicians');
  await expect(page.getByRole('heading', { level: 1, name: 'Technicians' })).toBeVisible();
  await page.getByRole('row').filter({ hasText: job.number }).getByRole('button', { name: 'Reassign' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Give it to').selectOption({ label: to.name });
  await dialog.getByLabel('Reason').fill('Better with scooters');
  await dialog.getByRole('button', { name: 'Reassign', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Reassigned' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: job.number })).toContainText(to.name);
  expect((await get<{ jobs: { id: string }[] }>(from.api, '/jobs/alarm')).jobs.map((j) => j.id)).not.toContain(job.id);
  expect((await get<{ jobs: { id: string }[] }>(to.api, '/jobs/alarm')).jobs.map((j) => j.id)).toContain(job.id);
  const card = await get<{ events: { reason: string | null }[] }>(head, `/jobs/${job.id}`);
  expect(card.events.map((e) => e.reason)).toContain('Better with scooters');
  await context.close();
});

test('the service head assigns from the board at 320px by keyboard, then changes it on the job page', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 800 } });
  await context.addCookies((await head.storageState()).cookies);
  const page = await context.newPage();
  await page.goto('/workshop/jobs/board');
  const open = page.getByRole('button', { name: `Assign technician ${waiting.number}`, exact: true });
  const card = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: waiting.number, exact: true }) });
  // innerText, not toContainText: the holder must start its own line, not run on from the time left.
  await expect.poll(() => card.innerText()).toMatch(/\nUnassigned/);
  await open.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: `Assign job ${waiting.number}` });
  await dialog.getByRole('button', { name: 'Assign technician' }).click();
  await expect(dialog.getByText('Choose a technician')).toBeVisible();
  // Who is set up for the type is said at the picker.
  await expect(dialog.getByText(/^Set up for this job’s product type: /)).toContainText(alice.name);
  await dialog.getByLabel('Give it to').selectOption({ label: alice.name });
  // A first assignment is not a move: no reason is asked.
  await expect(dialog.getByLabel('Reason')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Assign technician' }).press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Assigned.' })).toBeVisible();
  const change = page.getByRole('button', { name: `Change technician ${waiting.number}`, exact: true });
  await expect(change).toBeFocused();
  await expect.poll(() => card.innerText()).toContain(`\nNow with ${alice.name}.`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  await page.goto(`/workshop/jobs/${waiting.id}`);
  await expect(page.getByRole('definition').filter({ hasText: alice.name })).toBeVisible();
  await inMore(page, 'Change technician');
  const again = page.getByRole('dialog', { name: `Reassign job ${waiting.number}` });
  await expect(again).toContainText(`Now with ${alice.name}.`);
  await again.getByLabel('Give it to').selectOption({ label: bala.name });
  await again.getByLabel('Reason').fill('Alice is away');
  await again.getByRole('button', { name: 'Reassign', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Reassigned.' })).toBeVisible();
  await expect(page.getByRole('definition').filter({ hasText: bala.name })).toBeVisible();
  const held = (await get<Setup>(head, '/service/technicians')).jobs.find((j) => j.id === waiting.id);
  expect(held?.technicianId).toBe(bala.id);

  // A first assignment on a job page takes the main button away: the keyboard goes to the heading, not to nowhere.
  await page.goto(`/workshop/jobs/${waitingToo.id}`);
  await page.getByRole('button', { name: `Assign technician ${waitingToo.number}`, exact: true }).press('Enter');
  const first = page.getByRole('dialog', { name: `Assign job ${waitingToo.number}` });
  await first.getByLabel('Give it to').selectOption({ label: alice.name });
  await first.getByRole('button', { name: 'Assign technician' }).press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Assigned.' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: `Job ${waitingToo.number}` })).toBeFocused();
  await expect(page.getByRole('status').filter({ hasText: 'Next: the diagnosis.' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Diagnosis' })).toHaveAttribute('aria-selected', 'true');
  await context.close();

  // A technician works the job but can't give it away.
  const own = await browser.newContext();
  await own.addCookies((await bala.api.storageState()).cookies);
  const theirs = await own.newPage();
  await theirs.goto(`/workshop/jobs/${waiting.id}`);
  await expect(theirs.getByRole('heading', { level: 1, name: `Job ${waiting.number}` })).toBeVisible();
  await expect(theirs.getByRole('button', { name: /technician/ })).toHaveCount(0);
  await notOffered(theirs, 'Change technician');
  await own.close();
});
