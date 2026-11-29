// Every page's module loads: a form schema built from a contract at the top of a page (`.extend`, `.pick`, `.omit`)
// throws on load once the contract gains an object-level refine, which crashes the screen and which typecheck and
// build don't see (the GST rates page, after #444).
import { expect, it } from 'vitest';

const pages = import.meta.glob('./**/page.tsx');

it('loads every page’s module', async () => {
  expect(Object.keys(pages).length).toBeGreaterThan(100);
  const failed: string[] = [];
  for (const [path, load] of Object.entries(pages)) {
    await load().catch((e: unknown) => failed.push(`${path}: ${e instanceof Error ? e.message : String(e)}`));
  }
  expect(failed).toEqual([]);
}, 120_000);
