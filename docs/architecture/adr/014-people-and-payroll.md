# ADR-014: People and payroll

- Status: proposed
- Date: 2026-12-08
- Ticket: RAD-209 (M6-H0), the design basis for H1 to H5 and P1 to P3 of the M6 plan (RAD-212 to RAD-219).
- Decisions: D-13 and D-14 (Sarthak, 8 Dec), D-12, D-19, D-20 (docs/decisions.md).
- Builds on: [ADR-001](001-layers.md) §4 (lib-hr rank 3, lib-payroll rank 6), §6a (principals, links, scope),
  §8b (approvals); [ADR-006](006-ledger.md) §2, §3, F17; [ADR-012](012-operations.md) (My work); the register.

## Context

v1's HR set salaries and linked sign-ins at hire (RC-094). It let one person prepare, approve and pay a month
(RC-035), paid themselves advances (RC-034), and changed bank accounts with no trail or second person (RC-036,
RC-043). It averaged a raise over the month (RC-100), re-read today's rules for a past month (RC-013), and accepted
changes into a paid month (RC-098). Its PF, ESIC and PT were guesses (RC-102, RC-104), clock-in trusted the phone
(RC-178), leave was one flat allowance (RC-179), and a leaver kept their sign-in and got no settlement (RC-092,
RC-180). This ADR is the one design the eight slices share.

## Decision

### 1. Where it lives

| Library | Owns | Tables |
|---|---|---|
| lib-hr (rank 3) | employees, hiring, attendance, holidays, leave | `packages/db/src/hr/`: `tables.ts`, `tables-hiring.ts`, `tables-attendance.ts`, `tables-leave.ts` |
| lib-payroll (rank 6; imports lib-hr, lib-accounts) | salary, bank details, statutory tables, payroll months, payslips, advances, settlement | `packages/db/src/payroll/`: `tables-pay.ts`, `tables-statutory.ts`, `tables-runs.ts` |

Each file is named in `TABLE_FILES`. Settings are lib-platform settings (`hr.*`, `payroll.*`) under `settings:write`.

### 2. Employees and hiring (H1)

- **Hiring:** `openings` (title, open or closed) and `applicants` (an opening, name, phone and email as `pii()`,
  a stage: applied, interview, offer, hired or rejected, and notes).
- **"Hire" makes the employee** from the applicant, in one save: code, name, contact, designation, joining date,
  manager (an employee), work state (`work_state`, the two-digit GST state code, for PT and LWF). It sets **no salary and no sign-in** (RC-094): salary is
  `pay:write`'s (§3), sign-in is `users:write`'s.
- **Sign-in** is linked by `employees.user_id` (unique, references `users`; platform tables name no module), set or cleared by lib-hr's `POST /hr/employees/:id/sign-in` under `users:write`. Nobody links or unlinks their own (`own_account`, RC-034).
- **Statutory numbers** (PAN, UAN, ESIC number) are on the employee as `pii()`, added by P2.
- An employee is switched off, never deleted; applicants and employees are kept (D-12).

### 3. Salary and bank details (H2)

- **Salary history:** `salary_history` (employee, `from_date`, monthly basic, HRA, other allowances, whether PF is on
  the full basic or the ceiling). Every amount is `pii('pay')`. The row in force on a day is the latest `from_date`
  on or before it.
- **Bank details:** `bank_accounts` (employee, holder, account number, IFSC, `from_date`), `pii('pay')`. The list shows the last 4 digits only, even with `pay:read`. "Show" (`GET /payroll/bank-accounts/:id`, `pay:read`) returns one whole account and logs it as a look (ADR-001 §7a, RC-043).
- **Both change only by approval** (`defineApproval`): one person proposes and another approves the exact version
  seen (its hash). Proposing needs `pay:write`, and approving `payroll:approve` (`own_request` if the same
  person). The audit row keeps who proposed, who
  approved and when, with every amount and the holder, account number and IFSC redacted (RC-036). Nobody proposes a change to their own salary or bank details (`own_pay`), and nobody approves one either, whoever proposed it; rejecting your own is allowed (D-109).
- **A change dated into an approved or paid month is refused** (`month_closed`, RC-098).

### 4. Attendance (H3)

- **`attendance_days`** (employee, date): `status` (present, half day, absent, leave, holiday, weekly off), `source`
  (`clock` or `hr`), and a reason when HR set it.
- **A half-day leave shares its day with the worked half** (RAD-217): the row records the leave half, and its
  `status` is the worked half's, from a clock-in or HR's mark, so a clock-in on that day is allowed. The day pays 0.5
  for the leave if it's paid (over the balance it's unpaid, counted in `unpaid_halves`) plus 0.5 if the worked half
  is present (clocked in, or marked present by HR), and nothing for it if absent. Late marks and `hr.missing_out`
  don't apply to it. A full-day leave still takes the whole day, and refuses a clock-in (`day_marked`).
- **Clock-in and out are in My work** (`/me/clock`), on the server's time. The phone's location is stored and
  flagged when it's outside `hr.clock_radius_m` of the work place, but never trusted (RC-178). Further rules:
  - a clock-in opens only within `hr.clock_window` of the shift's start;
  - a clock-out closes an open clock-in up to `hr.clock_close_hours` (16) later, so a night shift ends on the
    next day, counted on the clock-in's date;
  - a day with no clock-out is `hr.missing_out` (half day) until corrected.
- **Nobody corrects their own attendance** (`own_attendance`); HR or their manager does.
- **HR's mark wins:** an `hr` row is never overwritten by a clock (RC-099). HR's corrections need
  `attendance:write` and a reason. The register keeps unsaved marks across paging (RC-105).
- **Holidays:** `holidays` (date, name), under `hr:setup`. A weekly off (`hr.weekly_off`, Sunday) is paid only in
  a week with a day present when `hr.weekly_off_needs_presence` (true) (RC-101).
- **An employee's own weekly off** (D-090, Sarthak, 1 Jan, RAD-278): `employee_weekly_offs` (employee, from day,
  weekday or none). The latest row on or before a day decides it, else `hr.weekly_off`. The register, leave and
  payroll ask one function. A change dated in a closed month is refused (`month_closed`).
  From a day on, `company` goes back to the company's setting, following later changes to it; null stays no weekly off.
- **Late marks:** after `hr.late_after_minutes` (15); each `hr.lates_per_half_day` (3) costs a half day.
- **No change to a day in an approved or paid month** (`month_closed`).

### 5. Leave (H4)

- **`leave_types`** under `hr:setup`: paid or not, days a year, accrual (monthly or yearly), carry-forward cap,
  encashed at exit or not. The defaults (D-14) are Earned (15 a year, accrued monthly, carries up to 45, encashed),
  Casual (7, no carry) and Sick (7, no carry).
- **An employee's own days** (D-090, RAD-278): `employee_leave_days` (employee, type, days a year) overrides the type's
  quota for accruals from then on. 0 means the type isn't given. Both are set under `employees:write`.
- **Balances are a ledger,** `leave_ledger` (employee, type, date, days, why: accrual, taken, carry, lapse or
  encashment), never a stored total. The `hr.leave-accrual` job runs on the 1st as a system principal with
  `leave:approve`. It adds each active employee's accrual for the month just ended, at most once per month (unique
  index), so a leaver accrues only for the months they worked (RC-179).
- **Asking:** in My work (`/me/leave`), for whole or half days. The balance is checked when asked and again when
  approved (`leave_short`), under the employee's row lock.
- **Approving:** the employee's manager, through My work, or a holder of `leave:approve`. Never the person asking
  (`own_request`). Approved days write the `leave` rows of §4 and the `taken` ledger rows in the same save.

### 6. The payroll month (P1)

- **`payroll_months`** (month, kind `regular` or `final`, status) and **`payslips`** (one per employee, frozen at
  approval: paid days, each earning, each deduction, employer PF and ESIC, net). All figures are `pii('pay')`.
- **States:** `open` (being prepared) → `approved` → `paid`.
  - **Prepare** (`pay:write`): works out every payslip from that month's attendance, leave and salary. Salary TDS
    and adjustments are entered per person, each adjustment with a reason.
  - **Approve** (`payroll:approve`): another person approves the exact payslips seen (`defineApproval`, the hash
    of every figure; RC-035).
  - **Pay** (`payroll:pay`): a third person (or the Owner, for a very small month: see the guards below).
- **Paid by the day:** each paid day earns 1/(the month's calendar days) of the salary in force that day, so a
  mid-month raise is paid at each rate for its days (RC-100). Paid days are present, paid leave, holidays and earned
  weekly offs. There's no fixed basis such as 26 (RAD-217): with weekly offs and holidays paid, it would pay a full
  month despite absences.
- **Rules as they stood:** the statutory rows in force on the month's last day are used. The `hr.*` and `payroll.*`
  settings a month uses are copied onto its `payroll_months` row when it's first prepared, and a re-prepare or
  reopen uses that copy, not today's values (RC-013). Everything is frozen in the payslips at approval.
- **D-14's defaults are confirmed once:** until an admin sets `hr.rules_confirmed` (after the labour adviser's check),
  no month can be approved (`rules_unchecked`), as `statutory_unchecked` guards the rates.
- **Reopening** an `approved` month needs `payroll:approve` and a reason. It posts the reversal of its entry dated in
  that month (refused if the period is locked, ADR-006), and goes back to `open`. **A paid month never reopens:** a
  correction is an adjustment in the next run.
- **Paying:** a batch is a set of the month's payslips, paid by bank or cash, and posts one `payroll_payment` entry
  for its total. The month is `paid` when every payslip is.
  - **The bank batch:** admin or owner downloads the bank list (§9) and sends it to the bank. Accounts then records
    the batch under `payroll:pay`, seeing its count and total only.
  - **D-20 and small batches:** per-person figures (payslips, salary, bank details) are `pay:read`'s. A batch shows
    only a total, and the books carry only totals, naming no one. A batch of fewer than `payroll.min_batch` (3)
    payslips can't be recorded without `pay:read` (`batch_too_small`), since its total would show a person's pay.
    Nor can a batch that would leave between 1 and `payroll.min_batch` − 1 of the month's payslips unpaid, since the
    month's total less the batch would show them; paying all the rest is allowed. This covers paying named people, a
    `final` month and a very small month, and stays admin or owner only (Sarthak, 8 Dec, D-20 in decisions.md).
- **Self-pay guards:** preparer, approver and payer are three people (`same_person`), with one exception (Sarthak,
  2 Jan, RAD-278): the Owner may pay a month of one or two payslips (and fewer than `payroll.min_batch`), even one they
  approved, but never one they prepared. It has its own route under `payroll:approve`, since the Owner doesn't hold `payroll:pay`
  and so gives no advances, pays no statutory dues and pays no larger month. Nobody gives themselves an
  advance (`own_advance`, RC-034).
- **Advances:** given under `payroll:pay` (entry `salary_advance`), with an amount to recover each month, deducted in
  later runs until cleared.
- **Lock order:** period `FOR SHARE` → the payroll month → employees by id → `holdSeries([JOURNAL_SERIES])` → the
  entry (ADR-006 §1).

### 7. Posting to the books (ADR-006)

| Event | Entry kind | Lines |
|---|---|---|
| Approval | `payroll`, dated the month's last day | Dr Salaries; Dr Employer PF and ESIC; Cr Salaries Payable (net); Cr PF, ESIC, PT and LWF Payable; Cr TDS Payable; Cr Staff Advances (recovered) |
| Payment batch | `payroll_payment` | Dr Salaries Payable; Cr Bank or Cash |
| Advance | `salary_advance` | Dr Staff Advances; Cr Bank or Cash |
| PF, ESIC, PT, LWF or salary TDS paid over (with its challan number) | `statutory_payment` | Dr the payable; Cr Bank |

These are the kinds and payroll controls ADR-006 §2 and §3 already have. P2 adds `lwf_payable` to its payroll
payables, and F17 stays the hand-worked figure.

**Paying over (RAD-237).** `statutory_payments` holds one row per payment: scheme (`pf`, `esic`, `pt`, `lwf` or `tds`), the
payroll month it is for, bank account (never cash), date, challan number and amount. It posts one `statutory_payment` entry,
Dr the scheme's payable, Cr Bank, under `payroll:pay` (admin and accounts), numbered `SP/YY-YY/NNNN`.
- **What is owed** for a scheme and month is the sum of that scheme's figure on the month's `approved` and `paid` payslips
  (regular and final), less its live payments. A payment is never more than that (`over_owed`; `nothing_owed` when none is).
  A challan number is used once per scheme (`challan_used`), until its payment is cancelled.
- **Dues owed** (RAD-237, architect's ruling): a scheme's month owed and paid over are shown and paid under `payroll:pay` with no
  small-batch rule, since the month's approval entry already carries each payable's total. Salary TDS is paid over here as
  the scheme `tds` (section 192, its own challan), never through lib-accounts' deposits of `tds_deductions`.
- **Salary TDS** is paid here too. A TDS deposit (ADR-009 §4) pays named `tds_deductions` rows, which payroll's TDS has
  not got, so it cannot pay it. The books check's TDS Payable figure leaves out `payroll` and `statutory_payment` lines as it
  has the `payroll` ones, and `('tds', 'statutory_payment')` joins the posting rules.
- **Cancel is the payment's own document** (`POST …/:id/cancel`, dated on or after it), which posts the mirror entry; the
  journal entry is never reversed by itself. It is refused while a line of the entry is matched to the bank statement
  (`bank_matched`). The owed figure comes back.
- **A month with a live payment does not reopen** (`statutory_paid`): cancel the payments first.
- **Locks:** the period `FOR SHARE` → the month's `payroll_months` rows `FOR UPDATE` (so two payments of one month, and a
  reopen, take turns and the second sees the first) → the series → the entry. A cancel takes the period, then its payment row, then the entry's bank-match turn (a match of the entry takes the same turn, so a cancel and a match never both commit), then the series.
- **Not built:** interest, late fees and return filing.

### 8. Statutory tables (P2, D-13)

- **Dated rows that an admin edits** under `payroll:setup`, as GST's are (D-08). They're seeded with current values,
  each marked unchecked until the CA or labour adviser confirms it. A month can't be approved on an unchecked row
  (`statutory_unchecked`).

  | Table | Holds |
  |---|---|
  | `pf_rates` | employee and employer rates (EPF and EPS split), EDLI and admin charges, the wage ceiling |
  | `esic_rates` | employee and employer rates, the wage limit, the two contribution periods (April to September, October to March) |
  | `pt_slabs` | state, monthly gross from and to, the amount, and February's amount |
  | `lwf_rates` | state, the employee and employer amounts, the months they're deducted in |

- **PF** is on basic, capped at the ceiling unless the salary row says full basic.
- **ESIC:** someone covered at the start of a contribution period stays covered for that whole period (RC-104).
- **PT and LWF** follow the employee's work state (RC-102).
- **Hand-worked tests pin every figure** (RC-167).
- **What isn't worked out is said on the payroll screens:** overtime, bonus, gratuity provision, minimum wage checks
  and salary TDS's own calculation (RC-103). TDS is entered per person (§6).

### 9. Payslips and the bank list (P3)

- **A payslip is read through a link** (ADR-001 §6a, action `payroll.payslip`). Its lifetime is
  `payroll.payslip_link_days` (7). It can be revoked, and its token is only in the answer.
  - **Sent by the worker** when the month is paid: an email to the employee only. Nobody else sees a token.
  - **Self-service:** a person makes a fresh link to their own payslip in My work (`/me/payslips`).
  - **The message text carries no figures** (RC-049).
  - It goes to the employee's sign-in address if they have one (linked only under `users:write`), else to their email only while it
    equals the copy last confirmed by someone with `pay:read` (`payslip_email`); an address changed since, by HR, a hire or an import,
    sends nothing until it's confirmed again (D-20, RAD-238). Confirming (`POST /payroll/employees/:id/payslip-email/confirm`, `payroll:approve`, so never HR, who sets the address) carries
    the address that was on screen and is refused if it changed since (`address_changed`); the person confirming sees it whole, logged
    as a look. The job and a resend compare at the moment of sending. Such a person shows as "Address not confirmed" and counts with
    those who have no address.
  - Which employees were emailed or skipped for having no address, and resending one, are `pay:read`'s (D-20); `payroll:pay`
    sees only the counts. A month paid again after a reopen sends again (RAD-238).
  - **As built (RAD-238):** when `pay` makes the month `paid`, it queues `payroll.payslip-email` through the outbox with the
    month's id only. The job (system principal, `payroll:pay`) makes one link per payslip in its transaction, mails each
    after that commits (as the quotation email does, ADR-001 §8) and records it in `payslip_emails` (`queued_at`, `sent_at`,
    and the unsent link's id, never a token). A retry or a second run mails no one twice: a payslip whose `sent_at` is at or
    after its `queued_at` is left alone, and a link made for a try that never went out is revoked and replaced. The token
    is in the mail's text and nowhere else: not the payload, an answer, a log or the audit trail. A person with no email
    address is skipped (a row with no `queued_at`). A month that isn't `paid` when the job runs mails nothing (a month
    reopens only before it is paid, and a payment can't be cancelled).
  - **Sent means a real mailer took it.** With no mail account the mailer is the unsent one (`live: false`): the job makes no link, records
    `failure = no_mail_account` and nothing as sent, and the screen says so; once one is set up, Send again works at once. A job that
    gives up records `send_failed`, shown as failed with Send again. One send that fails is recorded (never its error text, which can
    repeat a token) and the rest still go; the job fails at the end and retries only those not sent. The mailed link's id is kept, so a
    resend revokes the link already mailed.
  - **The payroll screen** (`GET /payroll/months/:id/payslip-emails`, `POST /payroll/payslips/:id/email`) lists a paid month's
    people as sent, waiting or without an address, and sends one again with a new link. Both are `pay:read`'s, since they name
    people paid (D-20); `payroll:pay` alone sees only counts (`GET /payroll/months/:id/payslip-email-counts`). A second click within 5 minutes of the last
    queueing is refused (`emailed_recently`), and a person with no address now is refused (`no_email`). The person can
    still open their payslip in My work.
- **The bank list** is the bank's transfer file for the payslips being paid by bank: a download under `pay:read`
  (admin or owner), logged. It leaves out anyone without an account number and IFSC, naming them instead (RC-166).
  Accounts records the payment from its count and total (§6).

### 10. Leaving (H5)

- **Recording an exit** (`employees:write`: date and reason) switches off the employee and their sign-in in the same
  save, which ends their sessions (RC-092).
- **Final settlement is a `final` payroll month** for that one employee, run, approved and paid as §6. It holds:
  - pay to the exit date;
  - encashed leave balances;
  - notice shortfall, recovered only when `hr.notice_recovery` is on (off by default);
  - outstanding advances, deducted;
  - gratuity after 5 years' service (15/26 × last basic × completed years), for the CA to check (RC-180). Two
    points for them: 4 years 240 days is often read as 5 years, and "last basic" usually means basic plus DA.
- **An exit recorded after the month was paid** (RAD-219): if the exit month's regular run is paid or part-paid, the
  final pays no salary days, only leave and advances. Days already paid after the last day are reported
  (`overpaidDays`), never deducted on their own: a person may enter an adjustment. A regular month from the exit month
  on that is approved with nobody paid refuses the final (`already_paid`): reopen it or finish paying it first.
- **Not built yet:** gratuity and notice recovery are a follow-up to RAD-219, and the settlement screen says so.
- **Everything is kept** (D-12): the employee, attendance, leave, payslips and settlement.

### 11. Keys and their default roles

| Key | What it allows | Default grants |
|---|---|---|
| `employees:read` | see employees, openings, applicants | admin, owner, hr |
| `employees:write` | hire, change, record an exit | admin, hr |
| `attendance:read` | see the register | admin, owner, hr |
| `attendance:write` | HR's marks and corrections | admin, hr |
| `leave:approve` | approve or refuse anyone's leave | admin, hr |
| `hr:setup` | leave types and holidays | admin |
| `pay:read` | see salaries, bank details, payslips, the bank list (D-20) | admin, owner, hr only |
| `pay:write` | propose salary and bank changes; prepare a month | admin, owner, hr only |
| `payroll:approve` | approve salary and bank changes; approve or reopen a month | admin, owner only |
| `payroll:pay` | record payment batches, give advances, pay over statutory dues | admin, accounts |
| `payroll:setup` | the statutory tables | admin |

- **Approving pay needs seeing it:** a month's approval view and decision need `pay:read` as well as `payroll:approve`
  (`pay_read_needed`), since nobody should approve pay they can't see. A reopen is not a maker's change: only whoever
  prepares or re-runs the month counts against approving it.
- **Self-service is not a key:** `/me/*` routes (clock, leave, payslip link) run under `session:read` for the
  person's own linked employee only. A person with no employee record is refused (`not_an_employee`).
- **A manager's approval** is checked against `employees.manager_id`, not a key, so the managers' roles don't need
  the second factor.
- **HR sees salaries and prepares the month** (D-109, Sarthak, 1 Jan, RAD-278; this changes D-20). HR never approves:
  admin or owner does, and accounts pays. Nobody changes their own pay (`own_pay`).
- All are `all` scope. The pay keys are `onlyRoles` (`permission_not_for_role`, as `pay:read`). Every key here
  except `employees:read`, `attendance:read` and `hr:setup` needs the second factor (D-19).

### 12. Who builds what

| Slice | Ticket | Builds |
|---|---|---|
| H1 | RAD-212 | `openings`, `applicants`; hire; `employees` gains manager and `work_state`; `employees.user_id` and its sign-in route |
| H2 | RAD-213 | `salary_history`, `bank_accounts`, their approvals and reveal; `pay:write` |
| H3 | RAD-214 | `attendance_days`, clock-in in My work, `holidays`, the `hr.*` attendance settings; `attendance:*`, `hr:setup` |
| H4 | RAD-215 | `leave_types` and defaults, `leave_ledger`, leave requests, the accrual job; `leave:approve` |
| P1 | RAD-216 | `payroll_months`, `payslips`, prepare, approve, reopen, pay, advances, the entries; `payroll:approve`, `payroll:pay` |
| P2 | RAD-217 | the employee's statutory numbers, the four statutory tables and their seed, PF, ESIC, PT and LWF in the run, `statutory_payment`, `lwf_payable`, the notice; `payroll:setup` |
| P3 | RAD-218 | the payslip link, its email and My work's link, the bank list |
| H5 | RAD-219 | the exit, the `final` month, settlement lines |

Migration numbers are taken at merge.

## Consequences

- No one person can set, approve and pay anyone's pay, their own included.
- A past month is always worked out, and reversed, on its own rules.
- Only admin and owner ever see a salary. HR and accounts work on attendance, leave and totals.
- Every salary or bank change needs both admin and owner, one proposing and the other approving, since only they
  hold `pay:write`.

## Alternatives considered

- **Buying payroll** (a statutory service): rejected by D-13.
- **A manager scope level in E7:** rejected for now. The manager check on leave is one comparison, and a new scope
  level would reach every list.
- **Payslips readable in the app by key:** rejected. A link to one payslip, sent only to its employee, keeps D-20
  without a per-record masking exception.
