// lib-service's route contracts (ADR-001 §6, ADR-011): declared once, shared by the API and the web app. Like every
// contract file it imports only zod and lib-common (D5), so the browser can load it. A job card answers no price,
// payment, balance or customer contact (ADR-011 §5): a technician reads it too.
import { dateString, emailString, idString, listInput, listOf, momentString, moneyString, principalOut, searchText, sessionContract, sortInput } from '@radcore/lib-common';
import { exportContract, printContract } from '@radcore/lib-platform/contract';
import { z } from 'zod';

/** A job's status (ADR-011 §2); the open ones, in the queue's order of stages. */
export const JOB_STATUSES = ['at_counter', 'diagnosis', 'quote', 'approval', 'repair', 'parts', 'ready', 'handed_back', 'returned', 'cancelled'] as const;
export const OPEN_JOB_STATUSES = ['at_counter', 'diagnosis', 'quote', 'approval', 'repair', 'parts', 'ready'] as const;
/** What the customer left with the device. */
export const ITEMS_LEFT = ['bag', 'box', 'remote', 'charger', 'other'] as const;
/** The warranty a job is taken in under: worked out from the sale date, or set against it with jobs:warranty. */
export const WARRANTIES = ['warranty', 'out_of_warranty', 'non_warranty'] as const;

const status = z.enum(JOB_STATUSES);
// The desk asks for a 10-digit Indian mobile, stored as E.164 (+91…), as the quick bill's lookup reads it.
const mobile = () => z.string().regex(/^[6-9][0-9]{9}$/, 'Enter the 10-digit mobile number');
const warranty = z.enum(WARRANTIES);
const text = (max: number) => z.string().trim().min(1).max(max);
// An optional text is sent as null, never as ''.
const optionalText = (max: number) => text(max).nullable();

/** A job in a list: no price, no contact. */
export const jobRow = z.object({
  id: idString(), number: z.string().nullable(), status, customer: z.string().nullable(), model: z.string(), serialNo: z.string().nullable(),
  issue: z.string(), warranty, receivedAt: momentString(),
});

/** The deadline clock a job is on, worked out when read (ADR-011 §8): when it is due, the time left (negative once overdue)
 * the time allowed (so the bar's full length) and its state; null where no clock runs. `daysOpen` is how long it has been open, banded green to 7, amber 8 to 14, red over 14. */
const clockOut = z.object({ kind: z.enum(['diagnosis', 'completion']), dueAt: momentString(), leftMs: z.number().int(), allowedMs: z.number().int(),
  state: z.enum(['normal', 'approaching', 'at_risk', 'overdue']) });
const timed = jobRow.extend({
  clock: clockOut.nullable(),
  daysOpen: z.object({ days: z.number().int(), band: z.enum(['green', 'amber', 'red']) }).nullable(),
});

/** What the device is, worked out for the desk: our unit's model and sale date, and the warranty they give today. */
const device = z.object({
  unitId: idString().nullable(), itemId: idString().nullable(), model: z.string().nullable(), soldOn: dateString().nullable(),
  warrantyMonths: z.number().int().nullable(), warranty,
  // A franchise sold it and no rider is recorded: its warranty can't be worked out yet (D-054).
  riderNeeded: z.boolean(),
});

/**
 * POST /jobs/customer (jobs:intake; the architect on RAD-180): every customer with exactly this phone (10 digits, as
 * E.164), each with their last 10 jobs, for the desk to choose one or make a new one. Names only: no contact, no money.
 * A POST, so the phone stays out of the URL and each customer shown is logged (access_log) with the lookup.
 */
export const findJobCustomer = sessionContract('POST', '/jobs/customer', 'jobs:intake', {
  input: z.object({ phone: mobile() }),
  output: z.object({ customers: z.array(z.object({ id: idString(), name: z.string(), jobs: z.array(jobRow) })) }),
});

/** GET /jobs/models (jobs:intake): the models we service, by name, and the product types, for the desk's pickers. A
 * model with no product type has it asked at intake. */
export const listJobModels = sessionContract('GET', '/jobs/models', 'jobs:intake', {
  input: z.object({}),
  output: z.object({
    items: z.array(z.object({ itemId: idString(), name: z.string(), sku: z.string(), productTypeId: idString().nullable(),
      warrantyMonths: z.number().int() })),
    types: z.array(z.object({ id: idString(), name: z.string() })),
  }),
});

/**
 * GET /jobs/device (jobs:intake): a serial looked up among the units we sold, with the warranty worked out from its
 * sale date and its model's warranty months (ADR-011 §4); with `itemId`, a model's warranty for a serial not ours.
 */
export const findJobDevice = sessionContract('GET', '/jobs/device', 'jobs:intake', {
  input: z.object({ serialNo: text(60).optional(), itemId: idString().optional() }),
  output: device,
});

/** The fields of a device taken in, at the desk or from a counter form ("Receive device"). */
const intakeShape = {
  partyId: idString().nullable(),
  customer: z.object({ phone: mobile(), name: text(200), email: emailString().nullable(),
    pincode: z.string().regex(/^[1-9][0-9]{5}$/, 'Enter the 6-digit PIN code').nullable(), city: optionalText(100) }).nullable(),
  itemId: idString().nullable(), modelText: optionalText(120), productTypeId: idString().nullable(), serialNo: optionalText(60),
  colour: optionalText(40),
  issue: text(1000), note: optionalText(1000),
  itemsLeft: z.array(z.enum(ITEMS_LEFT)).max(ITEMS_LEFT.length).refine((a) => new Set(a).size === a.length, 'Each once'),
  warranty, warrantyReason: optionalText(500),
  photoIds: z.array(idString()).max(3, 'At most 3 photos').refine((a) => new Set(a).size === a.length, 'Each photo once'),
  customerSignatureId: idString(), receiverSignatureId: idString(),
};
type Intake = { itemId: string | null; modelText: string | null; partyId: string | null; customer: object | null };
const hasModel: [(j: Intake) => boolean, { path: string[]; message: string }] = [(j) => j.itemId !== null || j.modelText !== null,
  { path: ['modelText'], message: 'Choose the model, or type it' }];
const hasCustomer: [(j: Intake) => boolean, { path: string[]; message: string }] = [(j) => (j.partyId === null) !== (j.customer === null),
  { path: ['customer'], message: 'Choose the customer, or add a new one' }];
const intakeInput = z.object(intakeShape).refine(...hasModel).refine(...hasCustomer);
/** POST /jobs/:id/receive's body: the same, with the form's id; the customer's signature may be the one they drew on the
 * form (null then), and any photos the customer sent count among the 3. */
export const receiveInput = z.object({ ...intakeShape, customerSignatureId: idString().nullable(), id: idString() }).refine(...hasModel).refine(...hasCustomer);

/**
 * POST /jobs (jobs:intake): a device taken in at the desk, received and numbered (`S1043`, drawn last). The customer is
 * one the lookup found (`partyId`), or a new one (`customer`), made unregistered with no credit through lib-accounts'
 * create-only function (`buyer_has_party` if the phone has one already). The model is ours (`itemId`) or typed
 * (`modelText`); its product type is the model's (`type_from_model` for another), else the one chosen. A warranty other than the worked-out one needs
 * jobs:warranty and a reason (`warranty_override`). Photos and signatures are files uploaded first.
 */
export const takeInJob = sessionContract('POST', '/jobs', 'jobs:intake', {
  input: intakeInput,
  // The technician the round robin gave it to (W3), or none: nobody is set up for its product type.
  output: z.object({ id: idString(), number: z.string(), technician: z.string().nullable() }),
  errors: ['warranty_override', 'rider_needed', 'not_a_model', 'type_from_model', 'buyer_has_party', 'company_profile_incomplete', 'wrong_file_kind', 'not_ready',
    'upload_refused'],
});

/** GET /jobs/queue (jobs:read, at the person's scope): the open jobs by stage, least time left first, with each stage's count. */
export const getJobQueue = sessionContract('GET', '/jobs/queue', 'jobs:read', {
  // `show: 'overdue'` lists only the jobs past their deadline; `overdue` counts them all, whatever is shown.
  input: z.object({ show: z.enum(['overdue']).optional() }),
  output: z.object({ counts: z.array(z.object({ status: z.enum(OPEN_JOB_STATUSES), n: z.number().int() })), overdue: z.number().int(), jobs: z.array(timed) }),
});

/** A job's days open: green to 7, amber 8 to 14, red over 14 (ADR-011 §8). */
export const DAYS_OPEN_BANDS = ['green', 'amber', 'red'] as const;
const registerRow = jobRow.extend({
  technician: principalOut.nullable(), closedAt: momentString().nullable(), daysOpen: z.number().int(), band: z.enum(DAYS_OPEN_BANDS).nullable(),
});

/**
 * GET /jobs/register (jobs:read, at the person's scope; RAD-189): every received job, open or closed, a page at a time,
 * newest first unless sorted. `state` is open (not yet handed back, returned or cancelled) or closed; `from` and `to` are
 * the dates it came in; `band` is its days open and only open jobs have one. No price or contact, as the queue.
 */
const registerFilter = z.object({
  search: searchText().optional(), state: z.enum(['open', 'closed']).optional(), technician: idString().optional(),
  partyId: idString().optional(), from: dateString().optional(), to: dateString().optional(), warranty: warranty.optional(), band: z.enum(DAYS_OPEN_BANDS).optional(),
  // Whether the job's bill is paid up: the money is the service head's (jobs:reports), so it is refused without that key.
  payment: z.enum(['paid', 'unpaid']).optional(),
});
export const listJobRegister = sessionContract('GET', '/jobs/register', 'jobs:read', {
  input: listInput(registerFilter, sortInput(['receivedAt', 'status', 'warranty'])),
  output: listOf(registerRow),
});

/** POST /service/job-register/exports (jobs:reports; RAD-189): the register as the screen's filter shows it, as a CSV file,
 * newest first. The key is its own: seeing the register (jobs:read) isn't leaving with it. No price or contact is in it. */
export const jobRegisterExport = exportContract('service.job-register', 'jobs:reports', registerFilter,
  ['Service No', 'Stage', 'Customer', 'Model', 'Serial number', 'Issue', 'Warranty', 'Technician', 'Received', 'Closed', 'Days open']);

/** The open stages the dashboard counts: a counter form isn't received yet. */
const DASHBOARD_STAGES = ['diagnosis', 'quote', 'approval', 'repair', 'parts', 'ready'] as const;

/** How many jobs each of the dashboard's lists holds at most. */
export const DASHBOARD_LIST_SIZE = 20;

/**
 * GET /jobs/dashboard (jobs:read, at the person's scope; RAD-189): the workshop's figures for the service head. Tiles: open
 * jobs, those waiting on an estimate (`quote`) and the oldest open one's days. Charts, each with its figures: jobs received
 * and handed back in each of the last 8 weeks (Monday first), open jobs by stage and by product type, and each
 * technician's handed-back jobs with their turnaround (received to handed back, in days). Lists: the estimates to
 * prepare and the jobs open 8 days or more, oldest first, 20 at most. Deadlines (W7): the overdue count and, as alerts, the open
 * jobs overdue or at risk, the least time left first. A technician's row also holds the turnaround breaches (a job ready
 * after a deadline) and the share ready in time; the technicians are listed only to one who holds jobs:reports, who also gets `money`.
 */
export const getJobDashboard = sessionContract('GET', '/jobs/dashboard', 'jobs:read', {
  input: z.object({}),
  output: z.object({
    tiles: z.object({ open: z.number().int(), quotes: z.number().int(), oldestDays: z.number().int().nullable(), overdue: z.number().int() }),
    weeks: z.array(z.object({ weekStart: dateString(), received: z.number().int(), handedBack: z.number().int() })),
    stages: z.array(z.object({ status: z.enum(DASHBOARD_STAGES), n: z.number().int() })),
    types: z.array(z.object({ name: z.string(), n: z.number().int() })),
    technicians: z.array(z.object({ technician: principalOut, handedBack: z.number().int(), averageDays: z.number(), late: z.number().int(),
      onTimePercent: z.number().int().nullable() })),
    quotes: z.array(registerRow), old: z.array(registerRow), alerts: z.array(registerRow.extend({ clock: clockOut })),
    // The money, for a caller who holds jobs:reports, else null: what the open jobs' approved estimates come to before GST, what is
    // still owed on the bills of jobs handed back, and those jobs, the biggest debt first, 20 at most.
    money: z.object({ pending: moneyString(), owed: moneyString(), unpaid: z.array(registerRow.extend({ billed: moneyString(), owed: moneyString() })) }).nullable(),
  }),
});

/**
 * GET /jobs/revenue (jobs:reports; RAD-189): what the jobs handed back from `from` to `to` (default the last 30 days, by the day
 * handed back) were billed before GST, by technician, by model and by category (the model item's category), each with its jobs' count.
 * Jobs without a live bill are not counted; a typed model is named as typed, and a job with no model item is under "Other" (an empty name).
 */
const revenueLine = z.object({ name: z.string(), jobs: z.number().int(), revenue: moneyString() });
export const getJobRevenue = sessionContract('GET', '/jobs/revenue', 'jobs:reports', {
  input: z.object({ from: dateString().optional(), to: dateString().optional() }),
  output: z.object({ from: dateString(), to: dateString(), total: moneyString(), technicians: z.array(revenueLine), models: z.array(revenueLine),
    categories: z.array(revenueLine) }),
});

/** GET /jobs/:id (jobs:read, at the person's scope): the job card as taken in, with its history. */
export const getJob = sessionContract('GET', '/jobs/:id', 'jobs:read', {
  input: z.object({ id: idString() }),
  output: timed.extend({
    // A job that has reached ready: its turnaround in whole days and whether both deadlines held.
    tat: z.object({ days: z.number().int(), onTime: z.boolean() }).nullable(),
    colour: z.string().nullable(), note: z.string().nullable(), itemsLeft: z.array(z.enum(ITEMS_LEFT)), soldOn: dateString().nullable(),
    warrantyReason: z.string().nullable(), photoIds: z.array(idString()), signatureIds: z.object({ customer: idString().nullable(),
      receiver: idString().nullable() }),
    events: z.array(z.object({ from: status.nullable(), to: status, reason: z.string().nullable(), at: momentString(), by: principalOut })),
  }),
});

/** The inbound receipt (ADR-011 §11), for the customer to keep. */
export const printJobReceipt = printContract('/jobs/:id/pdf', 'jobs:read', 'jobs');
