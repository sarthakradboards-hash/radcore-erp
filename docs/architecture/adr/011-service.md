# ADR-011: The workshop (service desk)

- Status: proposed
- Date: 2026-12-05
- Ticket: RAD-179 (M6-W0), from the M6 plan Sarthak approved on 5 Dec ("Approve as drafted"). The design basis for
  the workshop slices W1 to W12 (RAD-180 to RAD-191), which replace M6-14, M6-15, M6-23 and M6-25.
- Builds on: [ADR-001](001-layers.md) §3, §4 (lib-service), §6a (links), §8b (approvals), §8c (settings, series);
  [ADR-005](005-database.md) §7, §7a; [ADR-006](006-ledger.md) §1 (lock order), §4 (`service_bay`), §5 (units);
  [ADR-007](007-sales-documents.md) §5, §6, §7, §9, §10, §11 (the quick bill); [ADR-008](008-buying-and-stock.md)
  §9 (transfers), §12, §13.
- Source: the register (RC-064, RC-182); plan flow 8; Sarthak's four decisions of 5 Dec (docs/decisions.md). The company's
  current service desk, ServiceFlow, is the reference for features and screens only: no code, schema or wording is
  taken from it.

## Context

The workshop takes in a customer's vehicle, diagnoses it, prices the repair, gets the customer's yes, fits parts and
hands it back. ServiceFlow does that today, but it has no stock, no GST and no accounts. v1 let a fitted part be
deleted from a job card, so the stock was gone and nothing was billed (RC-064).

In RadCore a job uses what M2 to M5 already built: parties, items and units, stock, the quick bill, payments, links,
files and printouts. This ADR says how, and adds only what the workshop itself needs.

## Decision

### 1. Where it lives

**lib-service** (ADR-001 §3, rank 8) owns the job card and everything only the workshop uses. It has its own tables in
`packages/db/src/service/`, one tables file per family (§11). It calls lib-sales, lib-stock, lib-accounts and lib-purchasing (§10)
services.
Nothing calls lib-service. It needs no lib-ops: technicians are users (§5). ADR-001 §3's lib-sales row loses "estimate
links", which are the job's (§7).

### 2. Job statuses and moves

| Status | Means | Clock (§8) |
|---|---|---|
| `at_counter` | the customer filled the counter form (W2); not received, no number | none |
| `diagnosis` | received and numbered, with a technician | diagnosis |
| `quote` | diagnosed; the service head prices it | none |
| `approval` | the estimate was sent; waiting for the customer | none |
| `repair` | approved; being repaired | completion |
| `parts` | waiting for parts on order | completion, paused |
| `ready` | repaired, or not going to be (`outcome`: `repaired` or `not_repaired`, with its reason) | stopped |
| `handed_back` | repaired and collected; final | stopped |
| `returned` | collected unrepaired | stopped |
| `cancelled` | closed without hand-back | stopped |

The moves are rows in `state_transitions` (mirrored in lib-common's `STATE_TRANSITIONS`). The service moves a job with
a conditional update on its status, so two moves can't both win.

| Move | Key (§5) | Reason |
|---|---|---|
| (desk intake) → `diagnosis` | `jobs:intake` | - |
| `at_counter` → `diagnosis` ("Receive device") | `jobs:intake` | - |
| `at_counter` → deleted ("discard form") | `jobs:intake` | - |
| `diagnosis` → `quote` (diagnosis submitted) | `jobs:work` | - |
| `diagnosis` → `ready` (can't be fixed) | `jobs:work` | yes |
| `quote` → `approval` (estimate sent) | `estimates:write` | - |
| `quote` → `ready` (not worth repairing) | `estimates:write` | yes |
| `approval` → `quote` (revise before an answer) | `estimates:write` | - |
| `approval` → `repair` (approved) | the customer's link, or `estimates:write` recording their answer | - |
| `approval` → `ready` (declined) | the customer's link, or `estimates:write` | yes |
| `repair` → `parts` (part on order, with an expected date) | `jobs:work` | - |
| `parts` → `repair` (part received) | `jobs:work` | - |
| `repair` or `parts` → `quote` (more work found; asked again) | `jobs:work` | yes |
| `repair` → `ready` (repair done) | `jobs:work` | - |
| `ready` → `repair` (back to repair: failed the test at hand-back) | `jobs:work` | yes |
| `ready` → `handed_back` / `returned` | `jobs:hand_back` | `returned`: the `ready` reason |
| `diagnosis` to `ready` → `cancelled` | `jobs:cancel` | yes |
| `returned` or `cancelled` → `quote` if diagnosed, else `diagnosis` (reopen) | `jobs:cancel` | yes |

- **A reason** is a `reason()` (ADR-001 §6), kept on the job's history row.
- **Not repaired** is decided at `ready`. Hand-back of a `not_repaired` job is `returned`; of a `repaired` one,
  `handed_back`.
- **Cancel is refused once a part is fitted** (`parts_fitted`): fitted parts are always billed (§6), so that job is
  handed back.
- **Reopen** only from `returned` or `cancelled`. **`handed_back` never reopens:** a vehicle that comes back is a new
  job naming the old one (`comeback_of`), so the bill, the parts and the history of the first stay as they were.
- **A job's history** is `job_events`: append-only (ADR-005 §7), one row per move or event (status from and to,
  reason, who, when, and the technician on a reassignment). The clock (§8), the register and the tracking page read
  it. A self-intake form discarded before it's received is deleted, since it's a draft holding personal data.
- **A diagnosis tick names its check by text, not position** (RAD-183): `job_checks` is keyed `(job_id,
  product_type_id, text)`. W11's `setChecklist` rewrites positions, so a tick keyed by position would move to another
  check when the list is edited. Keyed by text, reordering moves nothing, and a renamed check starts unticked. The job
  shows the type's checks now, each with its tick, then any ticked check since taken off the list, read-only, so a
  diagnosis never loses what was checked. A check's text is unique within its type, ignoring case and outer spaces
  (`ux_checklist_items_text` on `(product_type_id, lower(btrim(text)))`), and `setChecklist` refuses a list naming
  one twice, compared the same way (`checklist_duplicate`, 400).

### 3. The Service No

- **ServiceFlow's style, carried on** (Sarthak, 5 Dec, "S1043"): `S` and the number, at least 3 digits (`S001` to
  `S999`, then `S1000`), with no year, **never reset by financial year.** It isn't a GST document, so ADR-007 §3's
  yearly format doesn't bind it. Series `service.job`, drawn when the job is received (desk intake or "Receive
  device"), last in its save (ADR-006 §1). A counter form has no number, so a discarded one leaves no gap.
- **Setting the next number** (to carry on from ServiceFlow's last number): `PUT /number-series/:key/next`, with a
  `reason()`, under `settings:write`. It takes the next number, which must be past the last number drawn
  (`behind_last_number`). It takes the series' turn first (`nextNumber`'s advisory lock), so it can't
  race a draw. Only a series declared `settable` takes it; `service.job` is the only one. Invoice and other GST
  series never are: a jump would break their consecutive numbering (Rule 46).
- **What W1 adds to lib-platform's series engine,** which today keeps one counter per series and financial year,
  steps it only by one, always prints `PREFIX/YY-YY/N`, and pads to 4 digits at least:
  - `defineSeries(key, prefix, { label, digits: 3, yearly: false, settable: true })`. `yearly: false` allows 3
    digits (yearly series keep 4 to 9) and a `max` of 9 digits;
  - a non-yearly series keeps **one counter row**, under the fixed year key `all` in `number_counters.financial_year`;
    `nextNumber` ignores the business date's year for it, and `formatNumber` prints `S` and the padded number, with no
    slashes;
  - its prefix is the declared one and can't be changed: the prefix route refuses it (`series_not_yearly`), so the
    trigger's prefix-by-year lookup never applies;
  - **the jump is safe in the database itself,** not only behind lib-platform's `settable` check, since the app
    login may execute the function (RAD-87: no code can skip a number):
    - **which series:** a table `settable_series (series, prefix)`, written only by migrations (the app login has SELECT
      only), holds the series that may jump; W1's migration adds `service.job`. `radcore.set_series_next(series,
      next, reason)` refuses any series not in it, and works only on its `financial_year = 'all'` row, so it can never
      move an invoice's or any yearly counter;
    - **its turn and row:** it takes the series' turn itself (`pg_advisory_xact_lock(hashtextextended('numbering.' ||
      series, 0))`, `nextNumber`'s key), then locks the counter row, so a direct call can't skip the turn;
    - **forward only:** the next number must be past the last one drawn (`behind_last_number`). If no number has been
      drawn yet, it makes the row;
    - **how the trigger lets it through:** `number_counter_step` admits a jump (keeps the new `last` on an update, or
      on an insert) only when `current_user` is `number_counters`' owner, the migration owner the function runs as,
      and the row's year is `all`. The app login can't become that role. A `set_config` setting is never the test,
      since any login can set one. Every other write still steps by one;
    - **its record:** it writes a `series_jumps` row (series, from, to, the reason, who, when) in the same
      transaction. That table is audited, and the app login has SELECT only on it, so only the function writes one;
    - **grants as 0095's:** `SECURITY DEFINER`, `SET search_path = pg_catalog, radcore, pg_temp`, owned by the
      migration owner, `REVOKE EXECUTE … FROM PUBLIC`, `GRANT EXECUTE … TO radcore_app`;
  - **its words:** `series_full` for a non-yearly series says the series' numbers have run out, not this year's;
  - its tests: draws are `S001`, `S002` across a 31 March to 1 April boundary with no reset; a jump to 1044 makes the
    next `S1044`; a jump backward is refused; a direct call for a yearly series (`sales.invoice`) or a series not in
    `settable_series` is refused by the database; a direct UPDATE of the counter by the app login still steps by one;
    a jump and a draw at once take turns.

### 4. Customers, devices and warranty

- **The customer is a party**, found by phone (`parties.phone`, E.164, the quick bill's lookup). The desk finds the
  customer with POST /jobs/customer (`jobs:intake`): the phone goes in the body, never the URL, and each party returned
  is recorded in access_log. A repeat customer's party is reused. A new customer is made by lib-accounts' create-only
  `addDeskCustomer` under `jobs:intake`: an unregistered party with no credit limit, from name, phone, city, PIN and,
  optionally, email. The counter form's own details sit on the `at_counter` job; they become or match a party only at
  "Receive device". The public form never creates a party.
- **The device** is an item (its model, with a `service_models` row: product type and warranty months, W11) and its
  serial. When the serial is one of our units, the job names that unit. A job carries its product type, from its
  model's or chosen at intake when the model has none, fixed from intake; only a counter form may lack one.
- **Warranty is worked out from the sale date:** a view `unit_sales` (unit, party, sale date: the business date of
  the invoice that billed its delivery line) gives the date; the job is under warranty if received within the
  model's warranty months of it. A fitted part has the warranty months of its `service_parts` row from the date of the
  bill that charged it, and a later job on that device finds it the same way. A device we didn't sell has no warranty
  unless `jobs:warranty` sets it, with a reason; so does any decision against the worked-out one.
- **A franchise's rider** (D-053, D-054, RAD-278): `unit_riders` holds who rode a vehicle away (name, phone, date
  bought), recorded by our staff (`units:register`: admin, sales, counter, service_head), against the delivery line it
  left on, so a return ends it. The date is from our invoice's to today. An invoice records at posting that its
  buyer was a franchise (`to_franchise`): for those units the warranty starts on the rider's date, and with none
  recorded nothing has started. Intake then asks for it, or takes a `jobs:warranty` decision with a reason
  (`rider_needed`).
- **Under warranty, a line costs ₹0.** Its estimate and bill lines are marked `warranty`, at rate 0.
- **A unit's page** shows its sale, warranty and jobs from lib-service (`GET /service/units/:id`, `stock:read`), worked
  out as the desk does. Its buyer and documents show only to someone who may read that sale, its jobs only within
  `jobs:read`.

### 5. Keys and their default roles

| Key | What it allows | Default grants |
|---|---|---|
| `jobs:read` | see job cards, the queue, the history | admin, owner, service_head, counter (`all`); technician (`own`) |
| `jobs:intake` | take in a device, receive or discard a counter form, correct intake details | admin, counter, service_head |
| `jobs:assign` | reassign a job (reason), set each technician's product types | admin, service_head |
| `jobs:work` | checklist, diagnosis, pick parts, part on order, fit parts, repair done, back to repair | admin, service_head (`all`); technician (`own`) |
| `estimates:read` | see prices on jobs and estimates | admin, owner, service_head, counter |
| `estimates:write` | price, send and revise an estimate; record the customer's answer; not worth repairing | admin, service_head |
| `jobs:warranty` | set warranty against the worked-out answer (reason) | admin, service_head |
| `jobs:share` | make the tracking link; send on WhatsApp | admin, service_head, counter |
| `jobs:hand_back` | hand back, with or without a bill | admin, counter, service_head |
| `jobs:cancel` | cancel and reopen (reason) | admin, service_head |
| `jobs:setup` | product types, models, parts and what they fit, checklists | admin, service_head |
| `jobs:reports` | money on the service dashboard (revenue, unpaid), and the register's export | admin, owner, service_head |
| `warranty_claims:write` | claim a part from its supplier, book the supplier's credit (§10) | admin, service_head, accounts |

- **Record scope (E7):** `jobs:read` and `jobs:work` name `jobs` in their `records`, owned by `technician_id`. So a
  technician sees and works only the jobs assigned to them.
- **A technician never gets prices, payments or customer contacts from the API.** The job card's contracts have no
  price, payment or balance field: prices are only in estimate contracts (`estimates:read`), payments and bills only
  in lib-accounts' and lib-sales' (keys a technician lacks). The customer's phone is a `pii()` field seen with
  `parties:contact`. The parts picker answers name, picture and fit, no rate. Each slice's tests read a technician's
  answers and find none of them.
- **A bill needs more than `jobs:hand_back`:** the hand-back bill is a quick bill (§6), so it also needs that bill's
  own keys (`sales:write`, `deliveries:write`, `invoices:write`), which the counter holds. Only the counter and admin
  bill by default; a service head who should bill is given those keys on the roles screen.
- None needs the second factor; none moves money that the payment keys don't already guard. Every new error code is
  declared on each route it can reach.

### 6. Parts, the bill and payments

- **Parts are stock items.** `service_parts` names the items used as spare parts, with their product type, the models
  they fit and their warranty months; pictures are the item's own (`item_picture`). The technician picks from the
  parts that fit the job's model (all of its type one click away), never a typed name.
- **A part is issued from stock when it's fitted** (Sarthak, 5 Dec). Fitting posts a stock transfer (ADR-008 §9) from
  the parts store (`service.parts_place`) into the workshop's bay (`service.bay`, a `service_bay` location, sellable),
  through lib-stock's route-less `transferForJob`, under `jobs:work` rather than `stock:move`. Serials move with it.
  The job keeps the fitted part (`job_parts`: item, quantity, units, the transfer). A fitted part can't be deleted
  (RC-064), and only a part on the approved estimate can be fitted (`not_approved`).
- **The bay holds only what's fitted and not yet billed,** so only the job's own documents reach it, as only job
  work's reach a job-work place (ADR-008 §9):
  - into it, only `transferForJob`. A plain transfer to or from a `service_bay` place is refused (`use_job`), and so
    are a count, an adjustment and opening stock there. A fitting transfer has no plain cancel (`use_job`): a fitted
    part never goes back unbilled;
  - out of it, only a delivery whose order has `source = 'job'` (below), and that delivery's lines pick exactly the
    batches and serials the job's fitting transfers put there, so one job's bill can't take another's part. Any
    other order delivering from a bay is refused (`use_job`);
  - goods that come back on a credit note go to a place that isn't a bay.
- **The hand-back bill is a GST tax invoice** (Sarthak, 5 Dec), made by lib-sales' quick bill (ADR-007 §11), called
  route-less from the hand-back: the job's party, the bay as its place, the fitted parts at their approved rates with
  their serials, the approved service lines, and the payments taken now. So the order, delivery, invoice, receipts,
  GST, credit check (ADR-007 §9, judged on what's left unpaid) and hold-then-complete are the quick bill's, unchanged.
  Tax is at the shop: parts are handed over there and the repair is done there.
  - **The job names its order and delivery** (`jobs.order_id` when it's billed or held, `jobs.delivery_id` when it's
    billed), not its invoice: Bill again invoices that same delivery, so the job's invoice is the delivery's one not cancelled, read
    from lib-sales. No table of bills is needed. There's only ever one, because lib-sales' own invoice route refuses
    a delivery of a `source = 'job'` order (`use_job`): only the hand-back and Bill again invoice it, always whole.
  - **The route** is `POST /jobs/:id/hand-back` (`businessDate`, `payments[]`), under `jobs:hand_back` and the quick
    bill's own keys. Its lines are the approved estimate's lines, each at its own rate and count: part lines take
    their serials and batches from the job's fitting transfers (`job_parts`), service lines and warranty lines (at 0)
    as approved. The estimate wins on rate and count; fitting more than approved is already refused (`not_approved`). Payments may be short or
    none for a named party: the credit check judges the rest.
  - **Holding the bill** (RAD-231): a bill that needs an approval is held as the quick bill's is, on the job
    (`POST /jobs/:id/bill/hold`, then `…/complete` or `…/drop`). The job stays `ready` and refuses every other move
    while held (`bill_held`); the counter's routes refuse a job's held order (`use_job`). A bill is held when the job's `order_id`
    names an order with a hold row: a reopened job keeps its first bill's `delivery_id`, so a missing delivery proves nothing.
    Dropping it puts `order_id` back to the order of the job's delivery, or null; completing sets both to the new bill.
  - **A repaired hand-back** refuses an approved part not yet fitted, or fitted in a smaller quantity than the
    estimate's lines for that item add up to (`parts_not_fitted`, naming it): the bill is what the customer approved,
    never silently less. An unrepaired one bills only what was fitted (below).
- **Service lines** (the service charge, labour) are items with `stocked = false` and a SAC as HSN. Their delivery
  lines move no stock and post no Goods Delivered Not Invoiced. W5 adds the column; W8 teaches deliveries. A service
  charge is always added by hand, never by itself. How they meet the checks and the returns:
  - **below cost** doesn't apply: a non-stock item has no cost, so it's never `cost_unknown`;
  - **list rate:** each service item is on the price list like any item (W11's setup), and its rate on a line is
    judged as any line's is (ADR-007 §9): below the list is a discount, and no list rate is `no_list_rate`. The
    estimate shows the issues the bill would raise (the quick bill's preview), so the service head sees them before
    sending. **The customer's approval of the estimate doesn't replace this check** (Sarthak, 2 Jan, RAD-278): at
    billing, a part or service with no list price still needs approval;
  - **GSTR-1:** a service item's unit is `OTH` (GSTN's "Others"), which W5 seeds in `units_of_measure` as
    `('OTH', 'Others', 2)`, so Table 12 never meets `uqc_missing` (ADR-010 §3). Not `NA`: it breaks the units'
    three-letter rule and isn't on lib-gst's UQC list, so the file check would refuse it (`uqc_unknown`).
- **Warranty lines** (§4) reach the quick bill marked `warranty`, at rate 0. The discount, below-cost and no-list-rate
  checks skip them, since `jobs:warranty` decided them; the credit check doesn't. Only lib-service sets the mark; no
  route takes it. A job wholly under warranty bills ₹0 and takes no payment.
- **Cancelling the bill doesn't restock the parts.** Cancelling the invoice is lib-sales' (`invoices:cancel`, ADR-007
  §6) and leaves its delivery posted; a quick bill made for a job has `source = 'job'` on its order, and lib-sales
  refuses to cancel that delivery (`fitted_parts`). The job is billed again by invoicing the same delivery ("Bill
  again", `jobs:hand_back` and `invoices:write`). Parts the customer really gives back come back on a goods-back
  credit note, under its own approval.
- **Payments** go through lib-accounts: the quick bill's receipts at hand-back (cash, card, bank or UPI), a later
  receipt against the invoice under `payments:write`, and a correction by cancelling a receipt and entering it again,
  with its reason. The payment receipt prints with lib-sales' `receiptPrint`. **No advance is taken on a job** until
  CA-09 is answered (ADR-007 §5).
- **Handing back unrepaired** needs no bill unless parts were fitted; then they're billed as above.

### 7. Estimate, links and messages

- **An estimate** is a version of the job's priced lines (parts at list rate from `salePrice`, service lines, warranty
  lines at 0), made in `quote` under `estimates:write`, with a hash of what the customer is shown (ADR-001 §8b's
  version). Sending freezes it; revising makes a new version. A change after approval is a new version, sent and
  approved again.
  - **Changing it during the repair:** from `repair` or `parts` the job goes back to `quote`
    (`POST /jobs/:id/change-estimate`, `jobs:work`, with a reason). A part fitted since the job was last returned stays on
    the estimate at the quantity fitted (`fitted_part_changed`). A part billed at a return left with the device: it is
    neither asked for nor billed again, and can be fitted afresh. The last approved version counts, for fitting, the bill
    and the amount due, until a new one is approved, which marks the earlier ones `superseded`; a decline leaves it.
- **The customer's answer** is approve with a signature, or decline with a reason, against that version
  (`version_changed` if it was revised). The service head may record it for them, saying how it came (phone, in
  person).
  - **The signature, in steps** (RAD-184): PR 2 takes the customer's typed name (up to 100, a `pii()` field) and a
    tick ("I approve this estimate"), kept on that `estimates` row (one row per version) with its hash and the time.
    The bytes never pass through the API, so a PNG in the approve request is refused.
  - **The drawn signature** follows in a Part-of RAD-184 PR once the counter form's link-principal presign (RAD-181,
    #629) is on dev. It sits on the version, not in `job_signatures` (keyed `(job_id, signer)`, one per signer per
    job): that PR's migration, numbered at merge, adds `estimates.signature_file_id` (uuid, nullable, unique,
    references `files`), so there's at most one per version and no signer or key change.
    - The tracking link's token presigns kind `job_signature` (its own size and type limits and the file check) only
      while that version is `sent`, and only up to the link's own expiry. The file row is written at presign, under
      the job's row lock, and set on the version.
    - It's staged as the counter form's are, at `incoming/form/<kind>/<uuid>`. Approving copies it to `<kind>/<id>`;
      a second presign for the version (the customer drew again), a decline or a revision deletes the staged one.
    - Once that PR is in, approving through the link needs the drawn signature as well as the name (`signature_missing`).
- **One tracking link per job** (ADR-001 §6a, lib-platform's `createLink`, action `service.track`), made under
  `jobs:share`, lasting `service.track_link_days` (30, within `platform.public_link_max_days`). It shows the status in
  the customer's words, the estimate once sent with approve and decline, the job's documents so far, and photo
  upload while the job is `at_counter` or `diagnosis`. It shows no staff names, cost or internal note, and reads
  through `linkRecord`. A fresh link is made each time one is sent; the token is only in the answer (ADR-001 §7a).
- **WhatsApp is click-to-send** (Sarthak, 5 Dec): "Send on WhatsApp" makes a fresh link and opens WhatsApp on the
  customer's number with the message typed in. The person presses send. The job's history records what was sent, never
  the token. Automatic sending is M7's (M7-07).
- **The counter form** (W2) is a public page behind Turnstile and the door limits of the enquiry form (RAD-107). An
  `at_counter` form not received within `service.counter_form_hours` is deleted by a job. That admin setting runs from
  1 to 24 (default 24) and can't be raised past 24, since `incoming/`'s one-day rule would then delete a form's staged
  photos and signature before "Receive device".
  - **It ends with a form reference, not a Service No:** a short code, unique among open forms, which the customer
    shows at the counter. The Service No and the tracking link come on the receipt at "Receive device" (§3).
  - **Its photos and signature** are uploaded through a link principal (ADR-001 §6a): submitting the form returns a
    token for `service.counter_form` on that `at_counter` job, lasting until it's received or deleted. The token
    presigns `job_photo` (at most 3) and `job_signature` (at most 1) for that form only, with the kinds' own size and
    type limits and the file check. No session file key is involved, and the bytes never pass through the API.
  - **The file's row is written when it's presigned,** under the job's row lock (`job_photos` or `job_signatures`,
    naming the file). So two uploads can't both take the last place, an upload never confirmed isn't left with no
    owner, and deleting a form deletes its rows and the stored objects with them.
  - **Where a form's files are kept until it's received,** since the app may delete only under `incoming/` (ADR-004):
    the file check copies a form's upload to `incoming/form/<kind>/<uuid>` rather than to `<kind>/<uuid>`. No POST
    policy can reach that key: every policy names its one exact key and none uses `starts-with` (W2 tests this over the
    presign helper). The counter check views that checked copy. "Receive device" copies it to `<kind>/<id>`, `<id>`
    being the file's row made at presign, and deletes the staged one. So a receive retried after a failed save writes
    the same object again; a failed receive whose form is then discarded leaves that one copy unreferenced, which is
    accepted (rare, and found by its row id). Discarding a form, or its expiry, deletes both the upload and the staged
    copy, so no role change is needed. `incoming/`'s one-day lifecycle rule is the backstop: a staged copy is made
    after its form, so with the setting capped at 24 it never expires before the form does.
  - **The token only uploads:** it can't download a file or read the job, and the form's page shows only its
    reference.
  - **The form's own contact details** (name, phone, email, city, PIN) sit in a form-only table,
    `counter_form_details` (one row per `at_counter` job), audited with every one of those columns redacted
    (`redact => [name, phone, email, city, pincode]`), so `audit_log` keeps who and when but none of a discarded form's
    values. "Receive device" copies them into the party (§4) and deletes the row.

### 8. Deadlines (RAD-186)

- Two settings, `service.diagnosis_days` and `service.repair_days`, 2 each.
- **Diagnosis:** from receiving (desk intake or "Receive device") to the diagnosis being submitted.
- **Completion:** from the approval to `ready`. Time in `parts` doesn't count and is added to the deadline. A new
  approval restarts it.
- **No clock** in `at_counter`, `quote` and `approval`; it stops at `ready`.
- **States:** normal; approaching, under 50% of the time left; at risk, under 20%; overdue, past the deadline.
- **Computed, never stored:** the deadline, time left, TAT days, on time or breach, and days open (green to 7, amber
  8 to 14, red over 14) are worked out from `job_events` when read. Tests pin each rule with the fake clock.

### 9. Lock order (ADR-006 §1, ADR-008 §12)

Every save here takes this one order:
1. the period lock rows, `FOR SHARE`, for a save that posts (fitting, the bill, the supplier's credit);
2. **the job**, `FOR UPDATE`, before any other document. It's the source of what the others' documents come from, as
   a purchase order is of its receipts. Then lib-service's own rows: `warranty_claims` (by id), then the product
   type's assignment turn (W3). Then the other modules' documents in their own orders (the quick bill's held order,
   the transfer). Nothing locks a sales or stock document and then a job;
3. the party, through the quick bill's `holdParty`;
4. the stock positions, then the units (fitting: the parts store and the bay);
5. the series, last, in ADR-006 §1's order (`service.job` sorts with the rest by key).

An estimate answered through the link locks only the job. Two hand-backs of one job take turns at the job's row, and
the second finds it no longer `ready`.

### 10. Supplier warranty claims (W12, M6-15, RC-182)

- A claim names a supplier and lines, each naming a fitted part (`job_parts`) and a quantity. A part's claims never
  add up to more than was fitted (`over_fitted`), and an open claim can't name the same part twice (a unique index).
- **The supplier's credit is booked from their own credit note**, with its number, date and file (`supplier_credit`
  file kind), through a route-less lib-purchasing service: Dr Creditors (the supplier), Cr Cost of Goods Sold, and the
  input GST reversed at the note's rates, registered as a payable credit with the supplier. Its supplier number is
  unique per supplier, as a bill's is. W12 adds its hand-worked figure to ADR-006's.
  - **Its own document and entry kind** (RAD-191): lib-purchasing owns `supplier_credits` (supplier, their number,
    date, file, frozen totals, the posted entry) and `supplier_credit_lines` (item, quantity, rate, GST rate, tax);
    `warranty_claims` names the credit. It posts as a new entry kind, `supplier_credit`, not as `supplier_return`,
    which moves goods. Its tax lines join `gst_inward_lines` as a supplier return's do (sign −1, the whole tax as
    credit), so GSTR-3B and the books check see the ITC reduced. A booked credit has no cancel yet.

### 11. Tables, settings and who builds what

lib-service's tables split by family, so no two slices write one file; each is named in `TABLE_FILES`.

| Slice | Ticket | Builds |
|---|---|---|
| W1 | RAD-180 | `tables-jobs.ts`: `jobs`, `job_events`, `job_photos`, `job_signatures`; `tables-setup.ts`: `product_types`, `service_models`; the `service.job` series, a non-yearly series and setting its next number (§3); the `unit_sales` view; `job_photo` and `job_signature` file kinds (`jobs:*` keys); the job receipt printout; the queue by status; the keys of §5 |
| W2 | RAD-181 | the counter form door and `at_counter`; "Receive device"; the poster with its QR; `service.counter_form_hours` and its job |
| W3 | RAD-182 | `tables-staff.ts`: `technicians` (the user's principal id and `active`; lib-service's), `technician_skills`, `assignment_turns`; round-robin by product type, over technicians who are active there, whose sign-in is active and whose role holds `jobs:work`; reassignment; the new-job alarm through lib-platform's notifications; phone push as Web Push, carrying only the Service No |
| W4 | RAD-183 | `tables-work.ts`: `job_checks`, `job_parts` (picked); the checklist and diagnosis; can't be fixed |
| W5 | RAD-184 | `tables-estimates.ts`; `items.stocked`, the `OTH` unit and the service-charge item; the estimate printout; the job's link with the estimate and its answer; `service.track_link_days`; click-to-send |
| W6 | RAD-185 | `part_waits` (in `tables-work.ts`); `transferForJob`; fitting; the bay closed to other stock documents (`use_job`); "blocked on parts"; `service.bay`, `service.parts_place` |
| W7 | RAD-186 | §8: its two settings, the time-left bar, the Overdue tile |
| W8 | RAD-187 | the hand-back through the quick bill; `stocked = false` deliveries; the `warranty` line mark; `source = 'job'`, `fitted_parts` and deliveries from the bay only for a job; Bill again; unrepaired, back to repair, reopen, cancel |
| W9 | RAD-188 | the rest of the tracking page on that link: status in the customer's words, documents per stage, photo upload |
| W10 | RAD-189 | the register and the service dashboard, read from views; export under `jobs:reports` |
| W11 | RAD-190 | `tables-catalog.ts`: `service_parts` and what they fit, `checklist_items`; the setup screens; `service.receipt_terms`, `service.quote_terms`; the KingSong parts list as sample data on the test copy |
| W12 | RAD-191 | `tables-claims.ts`; lib-purchasing's `supplier_credits` and `supplier_credit_lines`; the `supplier_credit` entry kind and file kind; §10; `warranty_claims:write` |

- Each slice is one user-visible feature: its migration, service, API, screen and e2e. Its e2e covers its part of plan
  flow 8; W12 adds the whole journey (M6-25).
- **Sample data only** on the test copy. ServiceFlow's parts catalog is brought over at go-live, and its open jobs are
  closed in ServiceFlow first (Sarthak, 5 Dec); no job or history comes across.
- The shared registries (`permissions.ts`, `STATE_TRANSITIONS`, `TABLE_FILES`) only gain each slice's rows, as in
  ADR-008 §14. Migration numbers are taken at merge.

## Consequences

- The workshop adds no second way to bill, take payment, move stock, share a record or print. Its money is in the books
  the moment it's billed, and the GST returns see the service bill as any invoice.
- lib-sales and lib-stock each gain a small, route-less entry for lib-service (`transferForJob`; the quick bill's
  `warranty` mark and `source`), plus non-stock items. These are reviewed as lib-sales and lib-stock changes.
- Parts sit in the bay, valued in stock, from fitting to the bill. The bay's stock is what's fitted and not yet billed.
- The Service No is the one series that never resets by year: it carries on from ServiceFlow's numbers.

## Alternatives considered

- **Fitting as a delivery.** Each fitting would run the credit check, and a customer without credit would need an
  approval for every part. Rejected: the bay transfer issues the part, and the one credit check is at the bill.
- **Invoice lines without a delivery for service charges.** Rejected: it would break lib-sales' rule that an invoice
  bills deliveries, and every credit-note and GDNI rule built on it. Non-stock items keep the rule.
- **A bill of our own in lib-service.** Rejected: it would repeat GST, numbering, the credit check and payments.
- **Bringing over ServiceFlow's open jobs and history.** Rejected by Sarthak, 5 Dec: the catalog only.
