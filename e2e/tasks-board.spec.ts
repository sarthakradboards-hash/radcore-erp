// The task board (RAD-193, M6-O2): a project with tasks, a board move, and two people allocating one task at once,
// where the second is refused. Admin and owner both hold tasks:allocate. The project's name is new each run, so no
// other journey or rerun shares its tasks.
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, expectAccessible, test } from './fixtures.ts';
import { stateFor } from './people.ts';

test.use({ storageState: stateFor('admin') });

const column = (page: Page, name: string) => page.getByRole('region', { name, exact: true });

test('a project with tasks, a board move, and an allocation clash refused for the second person', async ({ page, browser, baseURL }) => {
  const project = `Project ${randomUUID().slice(0, 8)}`;
  await page.goto('/tasks');
  await expect(page.getByRole('heading', { level: 1, name: 'Task board' })).toBeVisible();

  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByRole('dialog').getByLabel('Name', { exact: true }).fill(project);
  await page.getByRole('dialog').getByRole('button', { name: 'Add project' }).click();
  await expect(page.getByLabel('Project', { exact: true }).locator('option:checked')).toHaveText(project);

  for (const title of ['Count the demo units', 'Call the courier']) {
    await page.getByRole('button', { name: 'New task' }).click();
    await page.getByRole('dialog').getByLabel('Title', { exact: true }).fill(title);
    await page.getByRole('dialog').getByRole('button', { name: 'Add task' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(column(page, 'To do')).toContainText(title);
  }
  await expectAccessible(page);

  // The board move: To do → Doing, through the card's menu.
  await page.getByRole('button', { name: 'Move Count the demo units' }).click();
  await page.getByRole('menuitem', { name: 'Move to Doing' }).click();
  await expect(column(page, 'Doing')).toContainText('Count the demo units');
  await expect(column(page, 'To do')).not.toContainText('Count the demo units');

  // Two people open Allocate on the same unallocated task, then both save: only the first wins.
  const owner = await browser.newContext({ storageState: stateFor('owner'), baseURL: baseURL! });
  try {
    const other = await owner.newPage();
    await other.goto('/tasks');
    await other.getByLabel('Project', { exact: true }).selectOption({ label: project });
    for (const p of [page, other]) {
      await p.getByRole('button', { name: 'Allocate Call the courier' }).click();
      await p.getByRole('dialog').getByLabel('Person', { exact: true }).selectOption({ index: 1 });
    }
    await page.getByRole('dialog').getByRole('button', { name: 'Allocate' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(column(page, 'To do').locator('li', { hasText: 'Call the courier' })).not.toContainText('Not allocated');

    await other.getByRole('dialog').getByRole('button', { name: 'Allocate' }).click();
    await expect(other.getByRole('dialog').getByRole('alert')).toContainText('Someone else allocated this task first');
    // The refusal reloads the board behind the dialog: after Cancel the card shows its new owner, not "Not allocated".
    other.once('dialog', (d) => void d.accept()); // the refused choice is unsaved, so closing asks (RAD-277)
    await other.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    await expect(other.getByRole('dialog')).toBeHidden();
    await expect(column(other, 'To do').locator('li', { hasText: 'Call the courier' })).not.toContainText('Not allocated');
  } finally {
    await owner.close();
  }
});
