import { vyaparOpenDocumentsContract, vyaparPartiesContract, vyaparTdsContract } from '@radcore/lib-accounts/contract';
import { vyaparItemsContract } from '@radcore/lib-sales/contract';
import { vyaparOpeningBalancesContract, vyaparOpeningStockContract } from '@radcore/lib-stock/contract';
import { importFiles } from '@radcore/lib-platform/contract';
import { expect, it } from 'vitest';
import { unshownErrors } from '../../../../components/ui/form/issues.ts';
import { checkedEmpty, fileSchema, IMPORT_MESSAGES, importedOnArrival, importable, statusText } from './import-values.ts';

it('refuses a check with no file in its own words, which the file box shows (e2e on #536)', () => {
  const message = fileSchema.safeParse({ fileId: '' }).error?.issues[0]?.message;
  expect(message).toBe('Choose the file first, and wait for it to upload.');
  // Named by the box (useFieldName), the form has no "cannot save" alert for it.
  expect(unshownErrors({ fileId: { message } }, new Set(['fileId']))).toEqual([]);
});

it('words every refusal the start and the upload confirm declare, and the closed one to come', () => {
  for (const code of [...(vyaparPartiesContract.start.errors ?? []), ...(vyaparItemsContract.start.errors ?? []), ...(vyaparOpeningStockContract.start.errors ?? []), ...(vyaparOpeningBalancesContract.start.errors ?? []), ...(vyaparOpenDocumentsContract.start.errors ?? []), ...(vyaparTdsContract.start.errors ?? []), ...(importFiles.confirmUpload.errors ?? []), 'opening_closed']) expect(IMPORT_MESSAGES[code], code).toBeTruthy();
});

it('offers an import only after a clean dry run with rows in it', () => {
  expect(importable({ status: 'checked', commit: false, rows: 3 })).toBe(3);
  expect(importable({ status: 'checked', commit: false, rows: 0 })).toBe(0);
  expect(importable({ status: 'refused', commit: false, rows: 3 })).toBe(0);
  expect(importable({ status: 'queued', commit: false, rows: null })).toBe(0);
  expect(importable({ status: 'committed', commit: true, rows: 3 })).toBe(0);
});

it('knows a clean check of a file with no rows, and nothing else, as one', () => {
  expect(checkedEmpty({ status: 'checked', commit: false, rows: 0 })).toBe(true);
  for (const run of [{ status: 'checked', commit: false, rows: 2 }, { status: 'refused', commit: false, rows: 0 },
    { status: 'committed', commit: true, rows: 0 }, { status: 'queued', commit: false, rows: null }] as const) expect(checkedEmpty(run)).toBe(false);
});

it('keeps what a once-only step was on arrival, whatever a later read finds', () => {
  expect(importedOnArrival(undefined, false, 0)).toBeUndefined();
  expect(importedOnArrival(undefined, true, 0)).toBe(false);
  expect(importedOnArrival(undefined, true, 1)).toBe(true);
  // The person imports, leaves the window and comes back: the list now has rows, the finished run stays.
  expect(importedOnArrival(false, true, 1)).toBe(false);
});

it('says what a run is doing or did, never claiming a save a dry run didn’t make', () => {
  expect(statusText({ status: 'queued', commit: false, rows: null })).toBe('Checking the file…');
  expect(statusText({ status: 'queued', commit: true, rows: null })).toBe('Importing…');
  expect(statusText({ status: 'checked', commit: false, rows: 1 })).toBe('No problems: 1 row is ready. Nothing is saved yet.');
  expect(statusText({ status: 'checked', commit: false, rows: 0 })).toContain('nothing to import');
  expect(statusText({ status: 'refused', commit: true, rows: 2 })).toContain('Nothing was imported');
  expect(statusText({ status: 'committed', commit: true, rows: 2 })).toBe('Imported 2 rows.');
});
