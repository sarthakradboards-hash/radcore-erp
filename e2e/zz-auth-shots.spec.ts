// SCRATCH, never merged: pictures of the sign-in, invite and reset pages for RAD-277, with made-up data.
import { expect, test, type Page } from '@playwright/test';
import { codeFor, rememberSecret, seedPerson } from './people.ts';
import { submitPassword } from './sign-in-steps.ts';

test.describe.configure({ timeout: 240_000 });

async function shoot(page: Page, name: string) {
  for (const width of [1366, 768, 360, 320]) {
    await page.setViewportSize({ width, height: width > 700 ? 768 : 700 });
    for (const theme of ['light', 'dark']) {
      await page.evaluate((s) => {
        document.documentElement.dataset['theme'] = s;
        document.documentElement.style.setProperty('--font-sans', '"Liberation Sans"'); // GitHub's machine has no bold system font
      }, theme);
      await page.screenshot({ path: `shots/${name}-${String(width)}-${theme}.png`, fullPage: true });
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth), `${name} at ${String(width)}`).toBeLessThanOrEqual(width);
    }
  }
}
const open = async (page: Page, url: string, name: string) => {
  await page.goto(url);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.waitForTimeout(800);
  await shoot(page, name);
};

test('pictures: the link pages', async ({ browser }) => {
  for (const [name, url] of [
    ['reset-request', '/password-reset'], ['reset-new', '/password-reset/new#token=sample-token-0000000000'], ['reset-bad-link', '/password-reset/new'],
    ['invite', '/invite#token=sample-token-0000000000'], ['invite-bad-link', '/invite'],
  ] as const) {
    const context = await browser.newContext();
    await open(await context.newPage(), url, name);
    await context.close();
  }
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/password-reset');
  await page.getByLabel('Email address').fill('someone@sample.radcore.test');
  await page.getByRole('button', { name: 'Send the link' }).click();
  await expect(page.getByRole('status').first()).toBeVisible();
  await shoot(page, 'reset-sent');
  await context.close();
});

test('pictures: sign-in and its steps', async ({ browser }) => {
  const person = await seedPerson('owner');
  const context = await browser.newContext();
  const page = await context.newPage();
  await open(page, '/sign-in', 'sign-in');
  await submitPassword(page, person.email, 'not the password, but long enough');
  await expect(page.getByRole('alert').filter({ hasText: 'don’t match' })).toBeVisible();
  await shoot(page, 'sign-in-refused');
  const started = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/sign-in/second-factor/enrolment');
  await submitPassword(page, person.email);
  rememberSecret(person.email, ((await (await started).json()) as { otpauthUri: string }).otpauthUri);
  await expect(page.getByRole('img', { name: /QR code/ })).toBeVisible();
  await shoot(page, 'enrol');
  await page.getByLabel('Code from your authenticator app').fill(await codeFor(person.email));
  await page.getByRole('button', { name: 'Turn on and continue' }).click();
  await expect(page.locator('.recovery-codes li')).toHaveCount(10);
  await shoot(page, 'recovery-codes');
  await context.close();

  const again = await browser.newContext();
  const p2 = await again.newPage();
  await p2.goto('/sign-in');
  await submitPassword(p2, person.email);
  await expect(p2.getByLabel('Code from your authenticator app')).toBeVisible();
  await shoot(p2, 'code');
  await p2.getByRole('button', { name: 'Use a recovery code instead' }).click();
  await shoot(p2, 'recovery-code');
  await again.close();
});
