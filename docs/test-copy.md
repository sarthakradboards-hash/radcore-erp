# Trying the test copy (RAD-175)

The test copy runs RadCore v2 on Vercel in Mumbai, over a Supabase database that holds **sample data only** (ADR-004 §7,
D-01). Every name, GSTIN and amount is made up. Never enter real customers, suppliers or figures here.

## Signing in

Each built-in role has one sample person: `<role>@sample.radcore.test`. For example, `owner@sample.radcore.test`,
`accounts@sample.radcore.test` and `sales@sample.radcore.test`. Everyone uses the one sample password that Sarthak set.
Admin, owner, accounts and HR enrol an authenticator app at their first sign-in, as they would on the real system.
To see everything, use `dev@sample.radcore.test` or `admin@sample.radcore.test`: the owner role lacks some permissions.

## What's there: October 2026

Set date filters to **1 to 31 October 2026**. Everything below is in that month, posted through the app's own rules.

| Area | What to open | What you should see |
|---|---|---|
| Parties and items | Admin → Parties, Items, Locations | 3 customers (one in Karnataka, one walk-in), 3 suppliers (one in Gujarat), 2 scooters and a battery pack, a showroom, stores and a rejected-goods place |
| Stock | Stock → On hand | Opening stock from 1 Oct, plus what was bought, less what was sold |
| Buying | Purchases → Orders, Goods receipts, Bills | 2 purchase orders, each received in full and billed. The scooter bill is paid; the battery bill (IGST, from Gujarat) is still owed |
| Selling | Sales → Quotes, Orders, Deliveries, Invoices | A quote accepted into an order, an order from the Bengaluru dealer (IGST), and a walk-in sale. Each is delivered and invoiced |
| Money in and out | Accounts → Collect, Payments | The fleet paid in full, the dealer in part, the walk-in a cash deposit. One supplier payment |
| Expenses | Accounts → Expenses | October's rent (with GST) and a courier bill (cash, no GST) |
| Books | Accounts → Journal, Trial balance, Profit and loss, Balance sheet, Day book, Party ledger, Ageing | Every document's entry. The trial balance agrees |
| GST | Accounts → GSTR-1, GSTR-3B (month 2026-10), HSN summary | B2B and B2C lines, inter-state IGST, input credit from the bills and the rent |

Then try the work yourself: a new quote → order → delivery → invoice → receipt, or a purchase order → goods receipt.
Each one posts its own journal entry, which you can follow in the journal.

## What doesn't run here

The test copy has **no background worker**. Anything that would queue background work is refused at once, with
"This runs in the background, and the test copy has no background worker". It never spins.

- **Imports**: the Vyapar move and the masters workbook.
- **Exports**: report and list downloads to a spreadsheet.
- **File uploads**: attaching a supplier's bill or an expense bill, and pictures. Each upload is checked by the worker
  before it can be used. So a *new* purchase bill or expense can be drafted here, but not posted, because posting
  needs the attached copy. The sample bills and expenses carry a placeholder attachment: they post and read normally,
  but opening the attachment says the file isn't there.
- **Bank statements**: importing a statement, and so the auto-match that follows it.
- **Email**: invites and password resets. People can't be invited here; use the sample people.
- **Webhooks and the enquiry form**: lead webhooks are stored, never acted on. The public enquiry form refuses every
  send (Cloudflare's test key).
- **The schedule**: nothing runs on a timer, such as reminders or the 15-minute chores.

Printing a document (a PDF) runs inside the api, not the worker. If a print fails on the copy, note it: it's checked
at the smoke run.

Every one of these is tested in CI on PostgreSQL 16. On the test copy you just won't see them happen.

## Also worth knowing

- A free Supabase project **pauses after a week without use**. If sign-in fails after a quiet week, Sarthak resumes it
  from the Supabase dashboard.
- The copy is rebuilt only from `dev`, by the `review-copy` workflow: migrate, seed once, then deploy. The sample
  data is seeded once and never reset. Whatever testers add stays.
- If a seed run fails part-way, the next run refuses, because the database already holds some rows. To start again,
  reset the database (Supabase → Database settings → Reset database, or a new project). Then run the `review-copy`
  workflow with "logins" ticked.
- **Supabase's own services need to connect.** The migrations close the database to every login but the app's own,
  as production wants. On Supabase, that also shuts out its `postgres` user (the SQL editor) and its own services:
  the connection pooler, the data API and Storage. So right after migrating, the workflow gives `CONNECT` back to
  those of Supabase's roles that exist, as the owner login (`tools/supabase-connect.ts`). Symptoms of a run without
  that step:
  - the SQL editor says "permission denied for database postgres";
  - the pooler says "EAUTHQUERY … auth_query … timed out";
  - the dashboard shows the data API and Storage as unhealthy.
- **Deployments.** Vercel's free plan allows 100 deployments a day, and every PR push made a preview. `vercel.json` sets
  `git.deploymentEnabled` to deploy the `review-copy` branch only (the `**` rule turns off the rest; a branch matching a `true`
  rule still deploys), so PRs no longer count against it and the red Vercel check on them goes away. The builds' `ignoreCommand`
  stays as a second guard.
- **Connections.** The pooler's session mode lets only 15 clients in, and every warm or frozen function instance keeps its
  pools open. So set `DB_POOL_MAX=1` in Vercel: each instance then holds the app's one connection and the rate limiter's one
  (the limiter's pool is never larger than `DB_POOL_MAX`), and the app's connection goes back to the pooler after 3 seconds idle
  (`FUNCTION_IDLE_MS`). Production's processes are unchanged. Without it, a few instances fill the 15 slots and every request
  fails with `EMAXCONNSESSION` until the old instances die.
- **Transaction mode.** The pooler's transaction mode (port 6543) shares its connections between clients instead of holding one
  each, so many instances fit. It works with the app as it is: every transaction sets its principal and its three timeouts for
  itself (`set_config(…, true)`), locks are transaction advisory locks, the app names no prepared statements, and the rate limiter's
  own named statements are sent unnamed. To switch, change the port in Vercel's `DATABASE_URL`, redeploy, and check
  `/api/health`. `node tools/pooler-probe.ts` (with `DATABASE_URL` set) shows what the pooler does with startup settings, a
  transaction's settings, advisory locks and a statement name used by two clients.
- The copy is retired before Gate 0 (M8-20 to M8-22).
