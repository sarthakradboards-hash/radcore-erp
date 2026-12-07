import { supplierCreditFiles } from '@radcore/lib-platform/contract';
import { bookClaimCredit, cancelWarrantyClaim, createWarrantyClaim } from '@radcore/lib-service/contract';
import { expect, it } from 'vitest';
import { claims } from './claims.ts';

// Every error a claims route (or the credit note's upload) declares has its own wording on the claims page (auditor-3 on #690).
it('words every declared error of the claims routes', () => {
  const codes = new Set([...createWarrantyClaim.errors, ...cancelWarrantyClaim.errors, ...bookClaimCredit.errors, ...supplierCreditFiles.confirmUpload.errors]);
  expect([...codes].filter((c) => !(`claims.err.${c}` in claims) && !['not_found', 'invalid_input'].includes(c))).toEqual([]);
});
