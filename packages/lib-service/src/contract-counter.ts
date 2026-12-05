// The counter form's contracts (ADR-011 §2, §7; W2, RAD-181), re-exported by contract.ts: the public door the shop's QR
// poster links to, and the staff's list, "Receive device" and "discard". Like every contract file it imports only zod
// and lib-common (D5).
import { defineContract, emailString, idString, momentString, READ_TX, sessionContract, WRITE_TX } from '@radcore/lib-common';
import { z } from 'zod';
import { receiveInput } from './contract-jobs.ts';

/** GET /public/counter-form/models: the models we service and the product types, by name, for the public form's pickers. */
export const listCounterFormModels = defineContract({
  method: 'GET', path: '/public/counter-form/models', auth: 'public', rateLimit: 'enquiry', perm: null, tx: READ_TX,
  input: z.object({}),
  output: z.object({ items: z.array(z.object({ itemId: idString(), name: z.string(), productTypeId: idString().nullable() })),
    types: z.array(z.object({ id: idString(), name: z.string() })) }),
});

/**
 * POST /public/counter-forms: the customer's own form, with no sign-in. Behind Turnstile (a refused token is
 * `captcha_failed`) and the enquiry form's door limits. It stores an `at_counter` job: no number, no clock, no
 * technician and no party until staff press "Receive device". The customer's mobile is 10 digits, as at the desk.
 */
export const submitCounterForm = defineContract({
  method: 'POST', path: '/public/counter-forms', auth: 'public', rateLimit: 'enquiry', perm: null, tx: WRITE_TX,
  input: z.object({
    name: z.string().trim().min(1).max(200),
    phone: z.string().regex(/^[6-9][0-9]{9}$/, 'Enter the 10-digit mobile number'),
    email: emailString().nullable(),
    city: z.string().trim().min(1).max(100).nullable(),
    pincode: z.string().regex(/^[1-9][0-9]{5}$/, 'Enter the 6-digit PIN code').nullable(),
    itemId: idString().nullable(),
    modelText: z.string().trim().min(1).max(120).nullable(),
    productTypeId: idString().nullable(),
    serialNo: z.string().trim().min(1).max(60).nullable(),
    colour: z.string().trim().min(1).max(40).nullable(),
    issue: z.string().trim().min(1).max(1000),
    captcha: z.string().min(1).max(2048),
  }).refine((j) => j.itemId !== null || j.modelText !== null, { path: ['modelText'], message: 'Choose the model, or type it' }),
  output: z.object({ reference: z.string() }), errors: ['captcha_failed', 'not_a_model'],
});

/** GET /jobs/counter (jobs:intake): the forms waiting at the counter, oldest first, with what the customer wrote. */
export const listCounterForms = sessionContract('GET', '/jobs/counter', 'jobs:intake', {
  input: z.object({}),
  output: z.object({ forms: z.array(z.object({
    id: idString(), reference: z.string(), at: momentString(), name: z.string(), phone: z.string(), email: z.string().nullable(), city: z.string().nullable(),
    pincode: z.string().nullable(), itemId: idString().nullable(), modelText: z.string().nullable(), productTypeId: idString().nullable(),
    serialNo: z.string().nullable(), colour: z.string().nullable(), issue: z.string() })) }),
});

/** POST /jobs/:id/receive (jobs:intake): "Receive device": the form becomes a received, numbered job, as POST /jobs
 * makes one, with the same body (the desk checks the customer, the device and the warranty, and adds the items left,
 * the photos and the signatures). A form already received or discarded is `not_found`. */
export const receiveCounterForm = sessionContract('POST', '/jobs/:id/receive', 'jobs:intake', {
  input: receiveInput,
  output: z.object({ id: idString(), number: z.string(), technician: z.string().nullable() }),
  errors: ['warranty_override', 'not_a_model', 'type_from_model', 'buyer_has_party', 'company_profile_incomplete', 'wrong_file_kind', 'not_ready',
    'upload_refused'],
});

/** POST /jobs/:id/discard (jobs:intake): "never handed over": the form is deleted, since it is a draft holding personal data. */
export const discardCounterForm = sessionContract('POST', '/jobs/:id/discard', 'jobs:intake', {
  input: z.object({ id: idString() }), output: z.object({}),
});
