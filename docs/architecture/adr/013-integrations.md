# ADR-013: Integrations (Shopify, WhatsApp, Meta and Google)

- Status: proposed
- Date: 2026-12-05
- Ticket: RAD-195 (M7-00). Sarthak approved starting M7 without waiting for him (via the coordinator, 5 Dec). The
  design basis for the M7 slices (M7-01 to M7-12; plan.md §6 M7).
- Builds on: [ADR-001](001-layers.md) §6a (system principals), §8 (the worker), §8a (inbound work), §8c (settings);
  [ADR-002](002-data-access.md) §4 (the outbox), "The outbound client (L8)"; [ADR-004](004-runtime.md) §3 (runtime
  secrets); [ADR-005](005-database.md) §7; [ADR-007](007-sales-documents.md) (orders, deliveries, invoices, credit
  notes, payments); [ADR-011](011-service.md) §7 (click-to-send).
- Source: the register (RC-067, RC-068, RC-085, RC-138 to RC-141, RC-143, RC-183, RC-184, RC-213); plan flow 4;
  decisions.md (5 Dec: WhatsApp click-to-send in M6, automatic in M7).

## Context

M1 built the intake every outside delivery goes through (RAD-45): the provider's check on the raw body, the delivery
stored once under `(source, delivery_id)` and `(source, body_sha256)`, a 200, a job, and an alarm when a delivery is
still unprocessed after 30 minutes. M3 put the lead doors on it (RAD-107). The outbound client (L8) is the only way
out. `integration_secrets` holds the providers' secrets, set by the owner login with `tools/set-secret.ts`.

M7 adds the first integrations that change money and stock (Shopify) and the first messages RadCore sends by itself
(WhatsApp). This ADR adds only the shared rules those need. No outside account exists yet, and the repo is public. So
every slice is built and tested against synthetic payloads and fake servers. The real accounts are connected later.

## Decision

### 1. Where the work lives

ADR-001 §8a stands. lib-integrations holds each provider's client, parsers and checks, and no tables. The work
belongs to the module that owns the result:

| Provider work | Owner | Tables (new) |
|---|---|---|
| Shopify orders, edits, payments, refunds | lib-sales | `channel_orders`, `channel_order_events` (`sales/tables-channel.ts`) |
| Shopify item map, stock push | lib-stock | `channel_items`, `channel_stock_dirty` (`stock/tables-channel.ts`) |
| WhatsApp messages in, opt-out, sending | lib-crm (the send job), lib-platform (the message outbox) | `outbound_messages`, `message_templates`, `message_optouts` (platform) |
| Meta and Google leads, checks | lib-crm | `integration_checks` (platform) |
| Source status, stuck deliveries | lib-platform | `webhook_deliveries` gains `outcome`, `note` |

**The message outbox is lib-platform's** because lib-accounts (payment reminders, rank 5) and lib-service (rank 8)
both send, and neither can import lib-crm. `queueMessage(ctx, …)` in lib-platform checks the opt-out and inserts the
row in the caller's transaction. The job that calls WhatsApp is lib-crm's, the one library with both the messages and
`whatsapp` from lib-integrations. The worker binds the job contract to it, as `defineWebhook` takes a provider's check
as data.

### 2. Inbound: verification

Every provider's check runs on the raw body before anything is parsed (`WebhookVerifier`). A failure answers 401 and
stores nothing (RAD-45).

| Provider | Check | Delivery id |
|---|---|---|
| Shopify | `X-Shopify-Hmac-Sha256`: base64 HMAC-SHA256 of the raw body with the app's secret, compared in constant time | `X-Shopify-Event-Id`, else `X-Shopify-Webhook-Id` |
| WhatsApp, Meta | `X-Hub-Signature-256` (`hubSignature`, exists), and the GET `hub.verify_token` handshake | none: the body hash |
| Google lead forms | `google_key` in the body (`googleLeadCheck`, exists) | `lead_id` |

- **One path per topic,** for example `POST /hooks/shopify/orders-create`. The source names the topic, so no
  unsigned header decides what a body means.
- **No timestamp window.** None of these providers signs a time. Replays are refused by the permanent dedupe
  instead. Deliveries are kept forever (D-12), so a replay of any age finds its first copy, and the body hash catches
  an old body sent again under a new id (RC-067).
- The Shopify event-id header is checked against a recorded delivery once the store is connected (M7-11). Until then,
  the body hash alone is enough to refuse a replay.

### 3. Inbound: idempotency and order

Each outside record is one row, keyed by `(channel, external_id)`, for example `channel_orders`. Whichever event
arrives first creates it.

- **Events apply in the provider's order, not in arrival order.** Each event's own version (Shopify's `updated_at`)
  is compared with the row's `source_updated_at`. An older or equal event is recorded in `channel_order_events` and
  skipped, with the delivery's outcome `stale`.
- **A cancel before its create** makes the row as `cancelled`. The create that follows finds it, is recorded, and
  makes no order (RC-067).
- **A cancel can't undo goods that have gone.** On a delivered or invoiced order it's held for review (§5), never
  applied by itself.
- The job and the record change share one transaction (`defineWebhookJob`), so a retried job can't apply an event
  twice.

### 4. Inbound: outcomes and retries

`webhook_deliveries` gains `outcome` (`done`, `held`, `stale`, `refused`) and `note`, both set with `processed_at`.

- **`refused`:** a payload that fails its parser, or a topic with no handler. It's marked processed with the parser's
  reason, never retried, and shown on the status screen.
- **`held`:** made into a record that waits for a person (§5).
- **A thrown error** (the database, a lock) rolls back and the job retries: 3 attempts, 30 s doubling. Then it goes to
  `<job>.dead` with an alert. The delivery stays unprocessed, so the 30-minute stuck alarm still sees it (RC-084).
- **Retrying a stuck delivery** is a button on the status screen under `integrations:retry`. It sends the delivery's
  job again; it never edits the payload. The job is idempotent (§3), so a retry is safe.

### 5. Held, never guessed

An inbound record that RadCore can't take as it stands is **held for review**, never confirmed with a guess and never
dropped.

Shopify orders are held when:
- it's a test order (`test: true`);
- a line's variant has no `channel_items` row (RC-141: never matched on SKU text alone, though the screen may propose a
  match by SKU);
- the order's total, or its tax, differs from what lib-gst works out by more than ₹1 (RC-140);
- the price or credit checks of any order fail (ADR-007), which need an approval as usual;
- an edit, cancel or refund arrives for an order that has been delivered or invoiced (M7-03, D-21).

**The party and the place of supply.** A Shopify order is a B2C sale.
- **Its party is the customer, found by the order's phone only.** Email isn't used: an address typed at checkout
  proves even less than a phone.
  - An order with no usable phone is held (`no_phone`).
  - No party has the phone: a new plain customer is made in the shipping state, with no GSTIN.
  - One party has it and is plainly a retail customer (kind customer only, no GSTIN, no credit): it's that customer
    again.
  - Anything else is held (`party_unsure`): several parties with the phone, or one that's a dealer or has a GSTIN or
    credit. A person who releases the order has judged a single match.
  - There's no shared "Shopify" party: receivables, reminders and GSTR-1 need the real buyer.
- **The place of supply is where the goods go.**
  - For a shipped order, that's the shipping address's state. Shopify's province code maps to the GST state code in
    lib-integrations' parser.
  - For a store pickup, it's the pickup store's state (IGST Act s10(1)(c)), never the billing state.
  - An order with no shipping state, or a code that doesn't map, is held (`unknown_state`). That includes every
    pickup today, until a Shopify pickup location is mapped to its RadCore place.
  - Out of the company's state, the order is IGST, and lib-gst files it as B2CL above the B2C limit.
  - The ₹1 tax check above compares Shopify's tax with lib-gst's, worked out at this place of supply.

A held order shows on the held-orders list under `online_orders:review`, which releases it (it then takes the normal
path) or rejects it with a reason. RC-212 still applies: the lead-sources "ignore" never reaches an order.

### 6. Outbound: queues, retries and "unknown"

- **No outside call inside a database transaction.** A job that calls out is a job with `tx: false` in three steps:
  1. a transaction that claims the row (`sending`, with the attempt's time);
  2. the call through the outbound client;
  3. a transaction that records the answer.

  lib-crm's Meta lead fetch, which calls out inside its job's transaction today (marked shortcut), moves to this shape
  in M7-08.
- **Calls that are safe to repeat** are retried by the job's retries, and a 429's `Retry-After` is honoured. These are
  reads, and Shopify's set-available-quantity, which sets an absolute number.
- **Calls that aren't safe to repeat** are never retried automatically when the outcome isn't known. A WhatsApp send is
  one of them, since the Cloud API takes no idempotency key.
  - A timeout, a dropped connection or a 5xx after the request left marks the message `unknown`, never `failed` or
    "not sent" (RC-184).
  - A person then picks "Send again" (accepting a possible duplicate) or "Mark as sent".
  - A clear refusal (4xx with the provider's error) is `failed`, with the provider's code.
  - **A row left in `sending`** (the worker died between steps 1 and 3) is moved to `unknown` by the stuck watch
    every 15 minutes, once its claim is more than 10 minutes old. 10 minutes is well past the client's timeout. It
    is never marked "not sent", so a person sees it and decides (RC-184).
- **Statuses only move forward.** An outbound message goes `queued → sending → sent → delivered → read`, or to
  `failed` or `unknown`. A status webhook (WhatsApp `statuses`, matched by the message id the send returned) never
  moves one back.
- **The debounced stock push (RC-183).** The jobs engine has no debounce. Instead:
  - every stock movement of an item that has a `channel_items` row upserts
    `channel_stock_dirty (item_id, location_id)`, with `marked_at`, **inside the movement's own save**;
    - it does this after the stock positions and units (ADR-006 §1 steps 4 and 5) and before the series (step 6);
    - it takes the rows in `(item_id, location_id)` order, as step 4 does;
    - so a committed movement is always marked, and a rolled-back one leaves no mark;
    - keyed by item and place, it never makes two places' movements of one item wait for each other, beyond what
      step 4 already locks;
  - a scheduled job, every minute and `oneAtATime`, takes the dirty rows, works out the available quantity, and sets it
    at the Shopify location;
  - it groups the rows by item, and deletes each one only if its `marked_at` hasn't changed since it was read. It
    deletes in `(item_id, location_id)` order too, so a delete can't deadlock with a movement that marks two places
    of one item.

  "Available" means on hand less held, summed over the places in the setting `stock.shopify_places`. Sarthak's
  answer (5 Dec) is the warehouse only, so an admin sets it to the warehouse place when the store is connected. With
  the setting empty, nothing is pushed.

### 7. Secrets and settings

- **Secrets live only in `integration_secrets`**, named `<owning module>.<provider>_<what>`, as the existing ones are
  (`crm.meta_app_secret`). M7 adds `sales.shopify_webhook_secret`, `sales.shopify_admin_token`,
  `crm.whatsapp_access_token` and `crm.meta_page_token`.
- **They're read per request** (`storedSecret`) and never logged. A token travels only in a request header, never in
  a URL (RC-213, L8).
  - The header is `Authorization`, except for a provider that names its own. Shopify's Admin API takes
    `X-Shopify-Access-Token`.
  - For that, the outbound client's `credential` gains an optional `header`, sending the token alone, with no scheme.
  - The named header gets the same guards as `Authorization`:
    - a caller can't set it (it joins the client's own headers);
    - it's dropped on a redirect to another origin;
    - it never appears in logs, audit rows or errors, since logs carry only the origin and path;
    - the URL check for the token still runs.
- **A secret is set only with `tools/set-secret.ts`, by the owner login.** The app login keeps read-only access. No
  screen ever takes a secret, so the status screen shows only whether one is set.
- **Things that aren't secret are settings** (ADR-001 §8c):
  - `sales.shopify_shop_domain`, checked against `^[a-z0-9-]+\.myshopify\.com$`;
  - `crm.whatsapp_phone_number_id` and `crm.whatsapp_business_account_id`;
  - `stock.shopify_places`;
  - `sales.shopify_account`, the clearing account for paid-online orders (§8).
- **Expiry watch (RC-213).** `integration_checks` keeps, per source: the last check, the last success, the last error
  code, and the token's expiry where the provider reports one (Meta's token debug). The daily watch alerts 14 days
  before an expiry and on any source whose last check failed. The app writes this table; it never writes secrets.
- **One Shopify store.** The own store only, for now. A second store or marketplace would add a store key to the
  secret names and `channel_orders`, and that needs a new decision.

### 8. Shopify money

- **A paid-online order is recorded as paid (RC-138).** Each successful Shopify transaction becomes a receipt into
  `sales.shopify_account`, a seeded Shopify settlements account (as card payments use `card_settlements`). There is one
  settlements account whatever gateway Shopify used; no gateway is named (Sarthak, 5 Dec). The receipt is set against
  the order's invoice when it's made. The payout into the bank, less the fee as an expense, is booked from the payout
  report, as card settlements are.
- **Settlement imports** (card-machine and Shopify payouts into the bank, RAD-201) are bank work.
  - Importing and booking them is under `bank:reconcile`, as statement imports and bank charges are.
  - Reading the imports is under `bank:read`.
  - They don't use `journal:post`: that key is for free-hand journals, and a settlement only books what its report says.
  - A payout that can't be booked as it stands is held. The held list, and acting on it, are under `bank:reconcile`
    on the bank screens, never on the online-orders list. `online_orders:review` is for sales and stores, and a payout
    is accounts' work.
  - A settlement file's kind is what the person picks until each provider's own headers are known. So a row whose
    reference, date and net were already taken under the other channel refuses the whole file (`other_channel`), the
    screen confirms the kind and the accounts before booking, and an import is undone whole
    (`/sales/settlement-imports/:id/undo`, `bank:reconcile`): the entries it booked are reversed and its booked and held
    rows may be taken again. A payout booked by hand stays as it is and keeps its reference, and the undo says how many
    it left (`leftBookedByHand`). A bank line already matched is unmatched first.
    - The undo reverses each entry through `reverseEntry`, dated the day of the undo (so a closed period over the report's
      own day doesn't stop it), marks its booked and held payouts and the import `undone` (a payout closed by hand is left
      `closed`, and a row of another file that matches one refuses it: "Row N was booked by hand"). Nothing is
      deleted. A matched bank line refuses it (`bank_matched`); an import that isn't `imported` refuses it (`wrong_status`),
      so a second undo changes nothing. The undo and a bank match of one of its entries take that entry's advisory turn
      (a journal entry has no row the app can lock), and imports take one turn between them, so the other-channel check
      and the booking can't overlap. An import made before payouts carried their import (0184) is refused (`undo_unavailable`). `ux_channel_payouts_external` is partial (`status <> 'undone'`), and the repeat check
      and the cross-channel check count only payouts that aren't undone.
    - An amount is to the paise: 100.005 refuses its row, never rounded.
    - `GET /sales/settlement-imports` (`bank:read`) lists the imports, newest first, to reach an older one.
  - **A payout that arrives by Shopify's webhook** is booked by a job whose system principal (ADR-001 §6a) holds
    `bank:reconcile` only, never the order webhooks' `sales:write`. Each webhook's principal holds only the key its own
    work needs.
- **A refund** becomes a credit-note draft for approval (`credit_notes:approve`), with a payment out of the settlements
  account. Nothing reduces an issued invoice directly.
- **Edits after confirming (D-21, Sarthak, 5 Dec):** before delivery, quantity, line and address changes apply to
  the order by themselves (a new version, through the order's own checks). After a delivery or the invoice, any edit
  or cancel is held for a person (§5), and a refund becomes the credit-note draft above.

### 9. Fixtures and fake servers (RC-143)

- **Layout.** `packages/lib-integrations/fixtures/<provider>/<topic>.<case>.json`. Each one is listed in
  `fixtures/manifest.json` as `synthetic` (made by hand to the provider's published shape) or `shape-recorded` (§10).
  A tools test fails on an unlisted file.
- **No signatures in fixtures.** A test signs the body at run time with a test secret, so the production check runs
  on it.
- **The production path.** Each provider's tests post the fixture through the real route, intake, outbox, pg-boss job
  and service (as `tools/lead-doors.test.ts` does), not to the service directly.
- **Fake servers.** Outbound calls are faked with the outbound client's injectable `Transport` in tests. e2e uses a
  recording transport, chosen by `RADCORE_FAKE_OUTSIDE=1`. It answers from fixtures and keeps what was sent for the
  spec to read. The runtime refuses to start with it when `NODE_ENV=production`, and the setting has no other use. The
  real TLS transport keeps its own test (`tools/outbound-tls.test.ts`).
- **Every case the register names has its fixture.** For example: a cancel before a create, a replayed body under a
  new id, a test order, a wrong tax line, an unmapped variant, a STOP from an unknown number, a send that times out,
  and a status for an unknown message.

### 10. Recording real payloads, once accounts exist

- Real payloads are recorded on staging after M8-11 connects the accounts. They are **never committed as recorded**:
  the repo is public, and they hold customers' details and store data.
- `tools/record-fixture.ts <delivery id>` exports a stored delivery and keeps only its shape. Field names, types,
  enums, booleans and currency codes stay. Every other value is replaced with a synthetic one of the same form, phone
  numbers and emails from test-helpers' factories.
- A person reads the result before it's committed. gitleaks runs on it as on all code.
- A shape-recorded fixture replaces the synthetic one for the same case. Any test that then fails shows where the
  hand-made shape was wrong. That is the point of M7-11.

### 11. Keys

| Key | Lets | Default roles |
|---|---|---|
| `integrations:read` | the status screen: sources, last deliveries, stuck and refused | admin, owner |
| `integrations:retry` | send a stuck delivery's job again | admin, owner |
| `integrations:manage` | the Shopify item map, message templates, run a connection check or catch-up | admin, owner |
| `online_orders:review` | release or reject a held online order | admin, owner, sales, stores |

All are all-only keys, with these defaults as Sarthak approved them (5 Dec). None moves money by itself, so none
needs the second factor. A released order still passes the
order's own checks.

Sending a message uses the key that shares the record it's about: `jobs:share`, `invoices:share` or
`receivables:remind`, as click-to-send does now.

## Consequences

- Nothing new is written for intake, retries, replays or alerts. M7 adds handlers, an outcome on deliveries, and two
  outboxes (messages, stock) on the existing jobs engine.
- Every slice can be built and tested tonight with no outside account. Connecting a real account is setting its
  secrets and settings, then the M7-11 recordings.
- A WhatsApp send whose outcome isn't known costs a person a click. That is the price of never sending twice
  silently, and never saying "not sent" when it was.
- Shopify orders reach the books by the same path as any other order: delivery, invoice, payment.

## Alternatives considered

- **Fetch the record back from the provider on every webhook** (treat the body as a hint). Rejected for now: it
  doubles the calls and needs the token on every delivery. The signed body is the record. M7-08's catch-up fetch
  covers what was missed.
- **A secrets screen.** Rejected: the app login would need write access to secrets. The owner's CLI stays until a
  later decision.
- **Debounce by delaying a job per item** (pg-boss `startAfter` and singleton keys). Rejected: the engine doesn't
  expose them, and a dirty table with one scheduled pusher is simpler and safe against two writers.
- **Retrying WhatsApp sends on a timeout.** Rejected: duplicates to customers (RC-184).
