# ADR-008: Buying and stock documents

- Status: proposed
- Date: 2026-11-22
- Ticket: the M4 plan's ADR-008 (approved by Sarthak, 22 Nov). The design basis for M4-01 (purchase orders), M4-02
  (goods receipt and QC), M4-03 (purchase bills), M4-04 (input credit), M4-05 (supplier returns and debit notes),
  M4-06 (transfers, counts and adjustments) and M4-07 (job work). M4-08 and M4-09 moved to M9 (D-10).
- Builds on: [ADR-005](005-database.md) §6 (business date), §7a (allocations), §7b (posted documents);
  [ADR-006](006-ledger.md) §1 (lock order), §2 (accounts), §4 and §4a (stock, batches), §5 (units), §6 (what each
  document posts), §8 (F2, F3, F4, F13, F14, F16, F21, F22); [ADR-007](007-sales-documents.md) §2 to §4 (guards,
  numbers, dates), whose conventions this ADR follows; [ADR-001](001-layers.md) §6a (record scope), §8b (approvals).
- Source: the register (RC-014, RC-023, RC-028, RC-056, RC-123, RC-124, RC-129, RC-130, RC-172, RC-205); plan flows 5
  and 7; CA-04, CA-51 and CA-52 (docs/source/10-Questions-for-CA-and-Counsel.md); D-10, D-15, D-21.

## Context

In v1 a supplier bill posted the moment it was typed, with no file and no draft (RC-172). It was never held against
the order or the goods received, its tax was recomputed at the order's rate, and a price difference sat in Goods
Received Not Billed for ever (RC-056). Duplicate bills were caught wrongly both ways, and a bill kept neither the
supplier's invoice date nor their GSTIN (RC-023). Batches were a label (RC-028). A supplier return debited the
supplier whether or not the goods were billed, against the latest bill, and couldn't be undone (RC-129). Rejected
stock could walk back to the shelf, transfers couldn't be undone (RC-124), a count that listed an item twice applied
the difference twice (RC-123), and job work could bring in a serialised good with no units (RC-130).

ADR-006 already says what each of these documents posts, with hand-worked figures. This ADR fixes, before M4 builds
them, each buying and stock document's states, approvals, checks, numbers, dates, keys and lock order. Where a rule
waits on the CA, the default here is the stricter reading.

## Decision

### 1. The documents

| Document | Table (lines) | Library | Posts | States |
|---|---|---|---|---|
| Purchase order | `purchase_orders` (`purchase_order_lines`) | lib-purchasing | nothing | draft → placed → closed or cancelled |
| Goods receipt | `goods_receipts` (`goods_receipt_lines`) | lib-purchasing | stock, units, journal | draft → posted → cancelled |
| Purchase bill | `purchase_bills` (`purchase_bill_lines`) | lib-purchasing | journal, and a revaluation (§7) | draft → posted → cancelled |
| Supplier return | `supplier_returns` (`supplier_return_lines`) | lib-purchasing | stock, units, journal | draft → posted → cancelled |
| Stock transfer | `stock_transfers` (`stock_transfer_lines`) | lib-stock | stock, units, journal | draft → posted → cancelled |
| Stock count | `stock_counts` (`stock_count_lines`) | lib-stock | stock, units, journal, when approved | draft → posted → cancelled |
| Stock adjustment | `stock_adjustments` (`stock_adjustment_lines`) | lib-stock | stock, units, journal, when approved | draft → posted → cancelled |
| Job work challan | `job_work_challans` (`job_work_challan_lines`) | lib-stock | stock, units, journal | draft → posted → cancelled |
| Job work receipt | `job_work_receipts` (`job_work_receipt_lines`) | lib-stock | stock, units, journal | draft → posted → cancelled |

- **A purchase order posts nothing,** so it carries no ledger guard; its service moves its states, and a CHECK holds
  the values. It's **closed** when every line is received, or **closed short** with a reason when a person closes it
  with lines still to come. It can be **cancelled** only while nothing has been received against it.
- **A debit note isn't a document of its own.** It's the billed part of a supplier return (§8), with its own number.
- **A supplier's bill for services** (freight, a job worker's charges, §11) is a purchase bill whose lines name no
  goods receipt. Expense bills that aren't purchases are M5-02's.
- **Drafts can be deleted;** posted documents are cancelled, never deleted (§2). Deleting a draft with a pending
  approval closes the request first (`withdrawPending`, RAD-114).

### 2. Database guards (ADR-005 §7b, RA004)

Every table above that posts attaches #185's two generic guards in its own migration, and adds its moves to
`state_transitions`, mirrored in lib-common's `STATE_TRANSITIONS`, as ADR-007 §2 does:
- `guard_posted_document(<table>, 'draft', 'cancelled_at,cancelled_by,cancel_reason,cancel_entry_id', '')`, with the
  moves draft → posted and posted → cancelled;
- `guard_document_line(<lines table>, <parent column>, 'draft')` on its lines.

`purchase_orders` has the moves draft → placed, placed → closed, and draft or placed → cancelled, and its lines
change only through its service (§5). While a document is a draft, anything on it changes. Its posting update sets
everything posting writes, and from then on only cancelling changes it.

### 3. Numbers (M2-04)

Each document draws its number from its own series (`defineSeries`), as the last step of the save that posts or
places it (ADR-006 §1). Drafts have none, so drafts thrown away leave no gaps.

| Series | Prefix (a setting) | Drawn when | Digits |
|---|---|---|---|
| `purchasing.order` | PO | placed | 5 |
| `purchasing.receipt` | GRN | posted | 5 |
| `purchasing.bill` | PB | posted | 5 |
| `purchasing.return` | SR | posted | 5 |
| `purchasing.debit_note` | DBN | posted, when the return has a billed part (§8) | 5 |
| `stock.transfer` | ST | posted | 5 |
| `stock.count` | SC | posted | 5 |
| `stock.adjustment` | SA | posted | 5 |
| `stock.job_work_challan` | JWC | posted | 5 |
| `stock.job_work_receipt` | JWR | posted | 5 |

The format is ADR-007 §3's, `PREFIX/YY-YY/NNNNN`. A supplier's own invoice number is a field on the bill (§7), never
one of these.

### 4. Dates (ADR-007 §4's rules)

Every document's `business_date` is in an open financial year after the period lock, not after today, and not before
the document it comes from (`date_before_source`):

| Document | Not before |
|---|---|
| goods receipt | its purchase order's date |
| purchase bill | the date of every receipt it bills |
| supplier return | the receipt its lines came in on; and, for its billed part, that bill's date |
| job work receipt | its challan's date |
| a cancellation | the date of what it cancels |

- **A bill's supplier invoice date** is the supplier's: it may be before the bill's business date, but not after it,
  and not after today (`supplier_date_after_bill`).
- Transfers, counts and adjustments have no source document.

### 5. Purchase orders and their approval (M4-01)

- **The supplier** is a party that can be bought from.
- **An overseas supplier (D-001, RAD-278; replaces D-10)** has a country and a currency. Its PO takes a currency and
  `fx_rate`, the rupees one unit of it is; any other supplier's PO refuses both. Each line keeps its rate as ordered
  (`foreign_rate`) and in rupees (`rate`). Totals, limits, receipts and stock use the rupee rate. It has no GST, and
  its printout shows only its own currency.
  - **An approval covers the currency, `fx_rate` and each `foreign_rate`,** not only the rupee figures, so a PO
    changed while it waits is refused `version_changed`. Once placed, its currency and `fx_rate` are fixed
    (`fixed_once_placed`).
  - Its goods can't be billed yet (ADR-010 §4); §7b drafts how they will be.
- **Lines** are an item, a quantity and a rate before tax. The tax figures are worked out by lib-gst as a sale's are
  (place of supply from the supplier's state against ours), computed on read while a draft and stored when placed. A supplier with no GSTIN, or on
  composition, charges no GST, so its lines are at 0% (§7a).
- **Placing.** The PO's total with GST, the figure it shows and what will be paid, is compared with the placer's role
  limit (Sarthak, 22 Nov, "Total with GST"):
  - **below it,** the PO is placed at once and takes its number;
  - **at it or above,** placing requests approval through `defineApproval`, kind `purchase-order`, under
    `purchasing:approve`. The PO stays a draft while the request is pending, and the approval's `approved` step
    places it.
  - **The limit is dynamic:** `purchase_order_limits (role, max_total)` gives a role its own limit, and a role
    without a row takes `purchasing.order_limit_default`. **Its default is 5,000:** 5,000 and above need approval
    (Sarthak, 1 Jan, RAD-278, in place of 0). 0 still sends every PO for approval.
  - **Setting the limits** (RAD-136): `GET /purchasing/order-limits` lists them under `purchasing:read`, and
    `PUT /purchasing/order-limits` sets one under `purchasing:approve`, with a `reason()`, as the discount limits are
    set. A null role sets the default. A null limit removes a role's own, so it takes the default again; given for
    the default, it resets it to 5,000.
  - Placing posts nothing, but `approved` checks the PO's date against the open year and the period lock, so the
    spec declares `lockFirst` (`lockPeriod`), as ADR-001 §8b asks of any spec whose `approved` takes the period lock
    (RAD-136). Its version is the PO's own lines and total.
- **A placed PO changes** only through its service. The approved total is recorded by the approval's `approved` step,
  outside the version hash, so an approval holds only for what it approved, as RAD-135 rules for credit:
  - an edit that raises the total above **the higher of the editor's role limit and that approved total** is
    **refused** (`over_approved`, RAD-136), and the PO keeps its lines. It's the editor's limit, not the original
    placer's, since the spend is committed by whoever edits: a role with a low limit can't raise a manager's PO up
    to the manager's limit. There's no pending revision: it would be a second copy of
    the lines, kept in step with receipts posting meanwhile, as sales' `change_over_checks` refuses (ADR-007 §1). The
    message says the way forward: more goods go on a new PO, a higher price is caught at the bill (§7's tolerance),
    and a rework is a close-short and a new PO;
  - a placed PO's supplier and date are fixed (`fixed_once_placed`), and no line goes below what's been received
    against it (`po_received`);
  - lowering a quantity or rate, closing short, and any edit within both limits save at once.
- **Receiving more than ordered is refused** (`over_ordered`). Extra goods need a PO line of their own; there's no
  quantity tolerance.
- **What a PO line counts as received** is its receipts' received quantity, accepted and rejected alike, net of
  cancelled receipts (RAD-137), and net of supplier returns once M4-05 posts them (Sarthak, 23 Nov, RAD-140). A draft
  receipt is judged with the line's other drafts too, so two drafts can't over-receive between them; posting judges
  against posted receipts. Rejects later re-inspected stay counted: they were received, and only their place changed.
- **A PO closes** when every line has received all it ordered, and **reopens** (`closed → placed`) when a cancelled
  receipt, or a supplier return (§8), brings a line below that again, so the goods can come on the same PO. A PO a
  person closed short, with a reason, stays closed (RAD-137, as ADR-007 §1 has sales orders do).
- **The sums count every receipt, whoever made it.** lib-purchasing's `services/received.ts` reads past the record
  scope under ADR-001 §6a's exemption, answering only quantities and ids for the lines its caller holds in scope, so a
  stores user at `own` scope can't over-receive against a colleague's receipt.
- The PO prints on A4 through RAD-120's engine (M4-01). It isn't a tax document, so personal fields print as the
  screen shows them.

### 6. Goods receipt and QC (M4-02, RC-028, RC-205)

Flow 5: goods arrive and are counted, but aren't in stock until QC has split them.
- **A receipt names one placed PO,** and each line names a PO line. A free item is a PO line at rate 0.
- **The draft** records what arrived: each line's received quantity, the location the accepted goods go to (of a
  sellable kind), and the rejects location (of kind `rejected`, `not_a_rejects_place` otherwise).
- **QC** fills each line's accepted and rejected quantities, which add up to what was received, with a reason for any
  reject. **Posting the receipt is QC done:** one save posts the accepted goods into their location and the rejects
  into the rejects location, both at the PO line's rate (ADR-006 §6, F2). Rejects never enter the selling average
  (RC-205).
- **Batches (D-15, §4a):** each line names the supplier's batch numbers and how many came in each. A line with none
  takes the receipt's own number as its batch. A batch is the item's from this supplier, so another supplier's same
  number is another batch (RC-028).
- **Serials:** a serialised item's line names each unit's serial at QC, split between accepted and rejected, with its
  chassis number where the item has the flag (F22). Accepted units are `received` as `new`, rejected ones as `damaged`.
  A serial already sold (a unit that's the customer's) is refused by name, `serial_sold`, and one already in our stock
  `serial_in_stock`, both before the database's RA008. A serial that went back to its supplier (`gone`) can come in
  again.
- **Cancelling a posted receipt** mirrors it, at the same values, only while nothing on it has been billed, returned
  or moved on (`receipt_in_use`). It locks the PO, then the receipt (§12), and a PO its receipts closed reopens if a
  line falls below what was ordered (§5).

### 7. Purchase bills (M4-03, RC-023, RC-056, RC-172)

- **A bill starts as a draft** with its file attached: a new file kind `purchase_bill` (PDF, JPEG or PNG, 10 MB),
  with the bills keys (`perms`). It posts only with the file (`bill_file_required`), so every posted bill can be shown
  (RC-172).
- **It records what the supplier's bill says:** the supplier's invoice number and date, and the supplier's GSTIN as
  printed, which must be the party's, or none for an unregistered supplier (`gstin_mismatch`).
- **A bill can come before the goods** (flow 5). Its draft lines then name PO lines. It posts only once every goods line
  names a posted receipt line, which the person picks when the goods are in. Until then it waits as a draft, with its
  file.
- **The duplicate check, right both ways (RC-023):**
  - a supplier's invoice number is unique for that supplier within the financial year of its date. Rule 46 makes a
    number unique for a financial year, so the same number from two suppliers, or from one supplier in two years,
    is allowed;
  - the number is compared as written, in upper case and trimmed, with "/" and "-" kept: "INV/1" and "INV-1" are
    different numbers;
  - a partial unique index on `(party_id, supplier_invoice_fy, supplier_invoice_key)` for bills that aren't
    cancelled holds it, mapped through `dbErrors` to `duplicate_bill`. A cancelled bill's number can be entered again.
- **Matched three ways (RC-056).** Each goods line names the receipt line it bills, and through it the PO line. A
  job worker's charge line names a job-work receipt line instead (§11); a CHECK holds each line to at most one source:
  - **quantity:** at most what that receipt line received, accepted plus rejected, less what's already billed and
    less rejects returned before they were billed. More is refused (`over_received`), with no tolerance. A line bills
    the receipt line's accepted goods first, and its rejects only beyond them, so billing the 2 accepted of F2's 3
    leaves the reject unbilled (F3, F4);
  - **rate:** a line billed above its PO rate by more than `purchasing.bill_tolerance_pct` (2%, Sarthak, 22 Nov)
    needs approval. A bill at or below the PO rate, or within the tolerance, posts.
  - **Approval** is `defineApproval`, kind `purchase-bill`, under `bills:approve`. The approver sees the lines over
    tolerance and the amounts that will post. Its `approved` step posts the bill, so the spec declares `lockFirst`.
  - The plan named the setting `purchases.bill_tolerance_pct`. Settings are keyed by module (ADR-001 §8c), so it is
    `purchasing.bill_tolerance_pct`.
- **Charges on a goods bill** (freight, packing, insurance) are lines of their own, naming no receipt. They're part of
  the goods' cost (AS-2), so they're spread over the bill's goods lines by value and join the price difference below.
  Charges above the same tolerance, as a share of the bill's goods value, need the same approval. A transporter's own
  bill is a service bill (§1).
- **Tax is the bill's own,** never recomputed at the PO's rate (RC-056). lib-gst works it out from the bill's lines at
  the rates in force on the supplier's invoice date, or at 0% from a supplier that can't charge GST (§7a). The person enters the bill's stated total, and a difference of
  more than the round-off is refused (`total_mismatch`), to be put right with the supplier.
- **What posts** is ADR-006 §6's row:
  - Goods Received Not Billed is cleared by exactly what the billed quantities accrued at receipt, so nothing is left
    stranded there (RC-056);
  - the price difference, plus any input GST that can't be claimed (§7a), goes by ADR-006 §4's rule: to stock across
    the sellable locations holding the item, and to Cost of Goods Sold for what's already gone;
  - **a billed reject's** difference goes onto the rejects location instead, so the reject's value is what was
    billed, and its return (§8) clears the supplier exactly.
- **Allocations (ADR-005 §7a):** `purchase_bills` is registered in `allocatable_documents` as a payable charge.
  Payments (M3-12) and debit notes (§8) apply to it.
- **TDS at the bill** (section 194Q or 194C) is M5-10's. Until then a bill carries none.
- **Cancelling a posted bill** mirrors its entry, only while nothing is applied to it (`guard_applied_cancel`) and no
  return has debited it. Its price difference comes back by ADR-006 §4's rule as things stand at the cancel: the part
  that went to Cost of Goods Sold from there, and the part that went to stock from the locations still holding the item,
  in proportion to their quantity, with what's gone since from Cost of Goods Sold (RAD-138).

### 7a. Input credit (M4-04, RC-014, CA-04)

A supplier charges GST only when it's `regular`: it has a GSTIN and isn't on composition (RC-014, RAD-267). Any other
supplier's order, bill and credit note lines are at 0%, by one shared rule, judged as the supplier stands when the
document is worked out; what's placed or posted keeps its figures. A bill from one that states GST is refused
(`total_mismatch`), to be put right with the supplier. A reverse-charge line isn't affected: its tax is ours (ADR-010
§4). What a regular supplier's bill claims is [ADR-009](009-accounts.md) §2's.

### 7b. Imported goods: what posts (draft; D-001, RAD-278)

**A draft. Nothing here is built until the CA answers** (CA-15, CA-16, CA-32, CA-53;
[the list](../../ca-questions.md)). Ordering (§5), receiving and the draft shipment are built, and post nothing beyond
the goods receipt. Freight is split by weight and duty by value (Sarthak, 1 Jan); insurance, clearing and the rest by
value.

- **New system accounts and entry kinds.** Import Costs to be Shared (`import_costs`, asset, a new control kind
  `import`) holds what bringing goods in has cost until a shipment shares it out. Two kinds: `bill_of_entry`, allowed on
  `party`, `gst` and `import`; and `import_shipment`, allowed on `stock` and `import`. `purchase_bill` and `opening` are
  allowed on `import` too.
- **The supplier's bill** is a purchase bill in the supplier's currency, with its own `fx_rate` and each line's
  `foreign_rate`. It clears Goods Received Not Billed, and its difference in rupees goes onto its receipt line's own
  units (ADR-006 §4). It has no GST, no reverse charge and no TDS. Its total in both currencies is kept.
- **The bill of entry** is a new document (`bills_of_entry`, draft → posted → cancelled) naming one shipment: its
  number, date, port code, customs value, duty and IGST, as customs printed them, with its file. It posts Dr Import
  Costs to be Shared (the duty), Dr Input IGST, Cr Creditors. The creditor is whoever is paid: customs, kept as a
  supplier, or the agent who paid for us. IGST never goes into the goods' cost. It's claimed in GSTR-3B 4(A)(1), in the
  bill of entry's own month.
- **Freight, insurance and the agent** are ordinary service bills. A charge line names the shipment instead of an
  expense category, so its amount before GST goes to Import Costs to be Shared. Its GST, reverse charge and TDS follow
  the rules they have now.
- **Posting the shipment** needs every cost on it to come from a posted bill or bill of entry (`cost_not_billed`): a
  typed figure is only an estimate. It posts Cr Import Costs to be Shared, and each receipt line's share onto that
  line's own units: Dr Stock in Hand for those still ours, Dr Cost of Goods Sold for those sold or gone. An item without
  serials follows ADR-006 §4's split for a bill's difference.
- **A cost that arrives later:** the shipment is cancelled, as a bill's difference is undone (ADR-006 §4), and posted
  again. A bill or bill of entry can't be cancelled while its shipment is posted.
- **Paying abroad** is F11's entry. A payment states the amount in the supplier's currency and the rupees the bank took.
  It clears the bill's rupees in proportion to its currency amount, the last payment clearing the rest, and the
  difference goes to Foreign Exchange Gain / Loss. An advance applied later posts the same difference on that day, as a
  new kind `fx_difference`, allowed on `party`. Amounts still owed at the year's end aren't revalued.
- **Books check:** Import Costs to be Shared equals the costs billed to shipments that aren't posted.
- **Lock order (§12):** `bills_of_entry` comes just before `purchase_bills`, and `import_shipments` just after.

| Rule in this draft | Confirmed by | If the answer differs |
|---|---|---|
| Duty, freight, insurance and clearing go into cost | CA-15 | which kinds of cost are shared, and which are an expense |
| Agents' and hauliers' GST is claimed | CA-16 | that GST is shared too |
| IGST is claimed in the bill of entry's month | CA-15 | the month only |
| The bill's own rate values it; differences go to gain or loss, an advance's included | CA-32 | the rate's date, and where the difference posts |
| No revaluation at the year's end | CA-32 | one more entry at the year's close |
| No tax deducted on goods paid abroad | CA-53 | a TDS section for payments abroad |

**F32. An import** (made-up figures; IGST at 5% is an example). Two scooters of equal weight, USD 1,000.0000 each,
ordered at 80.00000000. One is sold before the costs come in.
- Receipt: Dr Stock in Hand 1,60,000.00; Cr Goods Received Not Billed 1,60,000.00.
- Supplier's bill at 82.00000000, both still here: Dr Goods Received Not Billed 1,60,000.00; Dr Stock in Hand 4,000.00;
  Cr Creditors 1,64,000.00. Each scooter is now at 82,000.00.
- One is sold and invoiced: 82,000.00 to Cost of Goods Sold.
- Bill of entry, customs value 1,70,000.00, duty 17,000.00, IGST 5% of 1,87,000.00: Dr Import Costs to be Shared
  17,000.00; Dr Input IGST 9,350.00; Cr Creditors (customs) 26,350.00.
- Freight bill from another state, 6,000.00 with 18% GST: Dr Import Costs to be Shared 6,000.00; Dr Input IGST 1,080.00;
  Cr Creditors 7,080.00.
- Shipment: Dr Stock in Hand 11,500.00; Dr Cost of Goods Sold 11,500.00; Cr Import Costs to be Shared 23,000.00. Each
  scooter cost 93,500.00.
- Paid when the rate is 83.00000000: Dr Creditors 1,64,000.00; Dr Foreign Exchange Gain / Loss 2,000.00; Cr Bank
  1,66,000.00.

### 7c. An agent's commission (D-055, RAD-278)

Commission is worked out as an invoice posts and taken back by a credit note or a cancellation (`commissions`,
lib-sales). **An agent's month becomes a draft purchase bill for a service,** and posts as any such bill does: there's
no new entry kind.

- **Due only once the customer has paid** the invoice in full, judged when the draft is made. Until then its commission
  carries forward.
- **Paid, for commission, means with the customer's own money.** One rule serves the list and the bill:
  - counted: payments applied to the invoice, an advance carried over from Vyapar, and a credit note of **another**
    invoice that is itself paid by this rule;
  - the invoice's own credit notes lower what's left to pay but are no payment, so an invoice settled by them alone isn't
    paid;
  - not counted: a credit note of an unpaid invoice, or of a Vyapar opening invoice;
  - two invoices can't vouch for each other, and the answer never depends on which invoices are judged together.

  A paid invoice's credit can't pass on more than the customer paid for it, since its notes never exceed its total.
- **What goes on it,** invoice by invoice: what's due now, less what the agent's live bills already hold for it.
  - Due is the sum of the invoice's commission rows up to the month's end while it's paid, and 0 while it isn't, a
    cancelled invoice included.
  - So each commission is billed once. A payment reversed, a credit note or a cancellation after billing comes back as a
    minus on the next draft, and a customer who pays again puts it back.
  - For example: 500.00 is billed in May. In June the payment is reversed, so June's draft takes off 500.00. In July the
    customer pays again, so July's adds 500.00.
- **One charge line for the total.** If that's 0 or less, no bill is made and nothing is recorded, so the minus carries to
  the next month.
- **Months go forward:** a month before the latest one on the agent's live bills is refused (`later_month_billed`), since
  that bill already took in everything earlier. The same month can be drafted again, for what has been paid since.
- **It's only a draft.** A person enters the agent's bill number and date, attaches the agent's bill or signed
  statement, and posts it. GST, credit, TDS and the payment limit are those rules' own, at their present defaults
  (D-08).
- **What a bill holds** is recorded per invoice, with its sign, as the draft is made, holding the agent's row so that two
  drafts can't take the same commission. A live bill is a draft or a posted one: once the draft is deleted or the bill
  cancelled, its amounts no longer count, and the next draft picks them up. An amount changed by hand on the draft isn't
  followed; delete the draft and make it again.
- **Where it lives:** in lib-service, the lowest library that may call both lib-sales (what's owed) and lib-purchasing
  (the draft), as ADR-001 §3 says. lib-sales keeps what each bill holds. It needs `agents:read` and `bills:write`.
- **CA-54** confirms the document, the month and the tax deducted. Its answer changes the TDS row or the bill's date.

### 8. Supplier returns and debit notes (M4-05, RC-129)

- **A return takes rejects back to their supplier,** out of a location of kind `rejected`. Each line names the
  receipt line its goods came in on, so the supplier and the bill are known, never guessed from "the latest bill".
  Sellable stock is returned by moving it to rejects first, which is a transfer with a reason (§9).
- **Each line is split by what was billed.** Since a bill takes a receipt line's accepted goods first (§7), a return
  of rejects counts against the line's unbilled rejects first, and against its billed ones after:
  - **the billed part** of that receipt line is debited against **the bill that billed it:** Dr Creditors, Cr Stock in
    Hand, Cr Input GST at that bill's rates (ADR-006 §6, F4's variant). It draws a debit-note number (§3), is
    registered as a payable credit, and is applied to its own bill in the same save while the bill has anything
    open. What's left stays as credit with the supplier,
    applied to any of that supplier's open bills from the supplier's To pay page, and undone there. A return can't be
    cancelled while its credit is on a bill it didn't debit (`still_applied`);
  - **the unbilled part** goes back against Goods Received Not Billed (F4), with no debit note.
  - So only billed rejects are ever debited (RC-129).
- The goods leave at the rejects place's average. The supplier's side is what the receipt line accrued for them
  (unbilled) or the bills' rates (billed), and any difference goes to Cost of Goods Sold, as a bill's price difference
  on goods no longer on hand does (ADR-006 §4). What a line accrued is shared out exactly: returns take its rejects from
  the top, then accepted goods moved to rejects, and bills take its accepted goods from the bottom, then rejects, so
  whichever document takes a line's last unit clears what's left of its Goods Received Not Billed. Billed rejects go
  against the line's bills latest first, by bill date and then number (the architect on RAD-140).
- **Units** go out with `returned_to_supplier`, their batches with them.
- **The input GST reversal** posts with the return, the stricter reading. Whether it should wait for the supplier's
  own credit note is CA-52's question, and its answer changes timing, not shape.
- **A return can be undone (RC-129).** Cancelling it reverses its credit application first, then mirrors its entry
  and movements, and its units come back to the rejects location with `received` (allowed from `gone`).
- The debit note prints on A4 (M4-05). It's sent to the supplier, so it prints the supplier's name, address, state and
  GSTIN in full, as RAD-120 rules for documents of that kind.

### 9. Transfers (M4-06, RC-124)

- **A transfer** moves goods from one location to another, with a reason, posted at once (ADR-006 §6, F13). The
  person names the batches and serials going out, and the goods come in under the same batches.
- **Into `demo`,** serialised units take condition `demo` (F13). Out of `demo` they keep it, so an ex-demo unit is
  sold as one.
- **Rejected stock goes back to selling only through QC (RC-124).** A plain transfer out of a `rejected` location
  goes only to another `rejected` one. To any other place, sellable or not, it's refused (`needs_qc`), so a hop
  through a demo or franchisee place can't carry rejects back to selling (RAD-141). Rejects otherwise leave only by
  a supplier return (§8), an approved write-off adjustment (§10), or a **re-inspection**:
  - a route of its own, `POST /stock/transfers/requalify`, under `inward:qc`, the key that does QC at receipt, with a
    reason, posted at once as a `stock_transfers` row marked `requalified`, numbered from the transfers' series
    (RAD-137). A route has one key, so the plain transfer route never needs to check a second one;
  - it moves goods from a `rejected` place (`not_a_rejects_place` otherwise) to a sellable place of our own
    (`place_not_sellable`; a franchisee's store is refused `sell_to_franchise`, as for any transfer);
  - its serialised units take the one condition the inspection found, `new` or `used`, by `condition_changed`, and
    batch goods keep their batches. The goods move at the value they carry, so they join the selling average only now;
  - the plain cancel undoes it, the units back in their condition before: putting goods back in rejects needs no QC.
- **Job work locations** are reached only by job work's own documents (§11): a plain transfer to or from one is
  refused (`use_job_work`).
- **The workshop's bay** (`service_bay`) is reached only by the job's own documents ([ADR-011](011-service.md) §6):
  a plain transfer to or from one, a count, an adjustment or opening stock there, and a plain cancel of a fitting
  transfer are refused (`use_job`).
- **A transfer can be undone (RC-124).** Cancelling it mirrors it at the same values, dated the cancellation's day.
  It's refused if the goods are no longer where it put them, or a unit on it has moved since (`goods_moved_on`).
- **Stock for a franchise is sold, not transferred** (D-053, Sarthak, 1 Jan, RAD-278). A transfer into a `franchisee`
  place is refused (`sell_to_franchise`), and no new place of that kind is made. One out of it still posts, so stock
  there can come back.
- **No approval.** Plan flow 7 asks a reason of a transfer and an approval of counts and adjustments only.
- **What posts** is one `stock_transfer` entry with a Stock in Hand line for each location (ADR-006 §6, F13). It's one
  account, but its lines carry the location, so books by place agree with stock by place (ADR-006 §7). The total
  doesn't move.

### 10. Counts and adjustments (M4-06, RC-123)

- **A count** names a location, and its lines name an item, a batch (or "batch unknown") and the quantity found, with
  the serials found for a serialised item.
  - **An item listed twice is merged (RC-123):** lines for the same item and batch are summed into one, so two people
    counting two shelves add up. A unique key on `(count_id, item_id, batch_id)` `NULLS NOT DISTINCT` holds it.
  - **The count says when it was taken** (`counted_at`, not after it's submitted and not in the future). Each line's
    book quantity is the sum of the movements posted up to that moment, and the difference is what was found less
    that. The difference is what posts, so a sale made after the counting, whether before or after the approval, is
    neither missed nor counted twice.
  - **A batch left out is counted as 0 (Sarthak, 31 Dec, RAD-278):** for each item the count lists, every other batch
    the books hold at the place is added, found 0. The approver sees the difference, and approving writes it off. An
    item the count doesn't list at all is left as it is.
  - **A serial found here but booked at another location** is refused (`serial_elsewhere`): it's a transfer, not a
    gain here and a loss there.
  - **A serial the books don't know** is refused (`serial_unknown`). It comes in through its goods receipt, or through
    an approved adjustment that names its serial and, where the item needs one, its chassis number, so no unit
    skips those checks.
- **An adjustment** is a one-off in or out with a reason: goods damaged, lost or found.
- **Both change nothing until approved (flow 7):** `defineApproval`, kinds `stock-count` and `stock-adjustment`, under
  `stock:approve`, by someone other than the person who counted. The approver sees the differences and their values.
  Its `approved` step posts, so the spec declares `lockFirst`.
- **What posts** is ADR-006 §6's row and F14:
  - a shortage goes out at the location's average, and a gain comes in at it, or at the item's last `in` rate where
    the location holds none, else at its purchase price, as ADR-006 §4's estimate falls back (RAD-144); with none of
    them it's refused (`no_estimate`). It posts against ADR-006 §2's existing `stock_adjustment` account;
  - a serialised shortage is written off as lost, `scrapped`. An adjustment's own serialised gain is `received`, with
    the adjustment's number as its batch;
  - a difference between batches alone moves the quantity between them, at the same value, with no entry (F21).
- **Cancelling** a posted count or adjustment mirrors it, under `stock:approve`, with a reason.

### 11. Job work (M4-07, RC-130)

- **Each job worker has one location of kind `job_work`** (ADR-006 §4, F16). M4-07's migration adds
  `locations.party_id`, required exactly when the kind is `job_work`, and unique, so a challan finds its job worker's
  location.
- **The challan** sends inputs from a location of ours to the job worker's (ADR-006 §6, F16). Serialised inputs go with
  `sent_to_job_work`, and batches go with them. It's the delivery challan Rule 55 asks for goods sent for job work, so
  it prints the job worker's name, address, state and GSTIN in full, and the goods' value, which Rule 55 also asks for,
  in full whoever prints it; so its print is under `job_work:write`, not `stock:read`, and on screen the values stay
  `cost()` (RAD-142).
- **No challan sends from a `rejected` place** (`needs_qc`, as a plain transfer is refused, §9; RAD-141). What a job
  worker makes or sends back comes into our stock, so rejects sent out would come back sellable without QC.
- **The receipt** names the challan lines it answers, and says, for each:
  - **goods made:** the output item and quantity, and its charge rate. They come in at the inputs used plus the charge
    (F16). A serialised output names each serial, and each becomes a unit `received` with the receipt's number as its
    batch (RC-130). Without its serials, the receipt is refused (`units_mismatch`);
  - **inputs used:** out of the job worker's location. A serialised input used is `scrapped`, since it's now part of
    the output;
  - **inputs back unused:** returned to a location of ours, `received_from_job_work`;
  - **inputs lost:** to Stock Adjustment (F16), units `scrapped`.
  - **What it accounts for** is at most what each challan line sent, less what earlier receipts accounted for
    (`over_challan`). A challan is closed when everything it sent is accounted for, and can be cancelled only while no
    receipt answers it.
- **The charge** accrues to Job Work Charges to be Billed. **The job worker's bill** is a purchase bill (§7) whose
  lines name the receipt's charges (RAD-142):
  - **the line** (`purchase_bill_lines.job_work_receipt_line_id`, kind `job_work`) bills the receipt line's made
    goods at the job worker's rate, taxed at its own SAC, at most what that line made less what's billed
    (`over_received`);
  - **posting** clears what that quantity accrued, as goods lines clear Goods Received Not Billed (its share, so the
    last bill clears what's left), Dr Input GST where claimable, Cr Creditors; the difference goes by ADR-006 §4's
    rule to the made item's stock where it's still on hand, else Cost of Goods Sold;
  - **the tolerance** holds its rate to the receipt's charge rate, as a goods line's to its PO's, under the same
    `bills:approve`;
  - **a receipt whose charges a bill names** (one that isn't cancelled, drafts too) can't be cancelled
    (`charges_billed`). lib-stock can't read bills, so it's the database's guard: a trigger on `job_work_receipts`,
    mapped through `dbErrors`.
- **Section 143:** inputs not back within a year are a deemed supply. The job work list shows each open challan's age
  and flags those past `stock.job_work_return_days` (365). What tax then falls due is CA-51's question.
- **Costs stay masked for operations.** Job work screens show the documents' own quantities and charges. Stock values
  (the inputs' and outputs' worth at average) are `cost()`, masked without `cost:read`, as any cost is (RC-164).

### 12. Lock order (ADR-006 §1)

Every save here takes ADR-006 §1's one order:
1. the company profile and period lock rows, `FOR SHARE` (a posting approval's `lockFirst`);
2. the documents, in **one order by table whichever is being saved:** `purchase_orders`, `goods_receipts`,
   `supplier_returns`, `job_work_challans`, `job_work_receipts`, `purchase_bills`; each table's rows by id (ADR-005
   §7a: by table, never by id across tables). Job work comes before bills because a job worker's bill locks its
   receipts before itself (§11), and nothing locks a bill and then a job-work document (the architect on RAD-142).
   - **Returns before bills** is ADR-005 §7a's credits-first rule: a return's billed part is a payable credit applied
     to its bill (§8), and the credit-application trigger locks the credit, then the charge. So the return's own
     posting, a later credit application, and the reversal before a return is cancelled all take the return, then
     the bill.
   - The service reads the draft unlocked to learn its sources, locks them all in that order, then checks the
     draft's status again. So a receipt locks its PO, then itself; a bill its POs, receipts and job-work receipts, then
     itself; a return its receipts, itself, then their bills. No two saves wait on each other in a circle.
   - **Transfers, counts and adjustments** touch no other document, so each locks only itself, after these.
3. no party lock: no check here counts a supplier's balance. A payment to one takes its own, at payment (ADR-007 §8);
   from M5-10, a bill line with a TDS section holds the payee's row, so two bills take turns at the year's limit
   ([ADR-009](009-accounts.md) §4);
4. the stock positions, then new batch rows, in §4a's order;
5. the units, by id;
6. the numbering series, last.

**Approvals keep the order.** A decision locks its record's row before `approved` runs (ADR-001 §8b), so a bill
approval's `lockFirst` takes step 1 and then the bill's POs and receipts from step 2. The engine's lock on the bill
itself then comes after them, in its place. Counts and adjustments have no sources, so theirs takes step 1 only.

The duplicate-bill check is held by its unique index, not by a lock, so two saves of one number can't both post.

### 13. Keys and their default grants

| Key | What it allows | Default grants |
|---|---|---|
| `purchasing:read` | see purchase orders, receipts, bills and returns | admin, owner, stores, accounts |
| `purchasing:write` | draft, place, change, close short and cancel purchase orders (with `cost:read`, which Stores no longer hold; D-113, RAD-278) | admin, owner, accounts |
| `purchasing:approve` | approve a purchase order above its placer's limit, and set the limits (§5) | admin, owner |
| `inward:write` | record goods that arrived (`inward`, not `receipts`, which are payments: `receipts:print`) | admin, stores |
| `inward:qc` | inspect and post a receipt someone else recorded (`same_person`, every role; D-029, RAD-278); re-inspect rejects (§9) | admin, stores |
| `bills:write` | enter, post and cancel supplier bills | admin, accounts |
| `bills:approve` | approve a bill over the tolerance | admin, owner |
| `supplier_returns:write` | return rejects, raise debit notes, undo a return | admin, stores, accounts |
| `stock:move` | transfer stock and undo a transfer | admin, stores |
| `stock:count` | count stock and propose adjustments | admin, stores |
| `stock:approve` | approve counts and adjustments, and cancel them | admin, owner |
| `job_work:write` | send and receive job work | admin, stores, operations |

- **Record scope (E7):** `purchasing:read` names `purchase_orders`, `goods_receipts`, `purchase_bills` and
  `supplier_returns` in its `records`, owned by `created_by`. `stock:read` gains the stock documents
  (`stock_transfers`, `stock_counts`, `stock_adjustments`, `job_work_challans`, `job_work_receipts`). The ledgers stay
  out of every `records` (ADR-006 §1).
- **Who reads stock documents, on purpose:** `stock:read` is granted to the counter and sales, for picking stock, and to
  operations, for picking what job work sends out (RAD-142), so they can read transfers, counts, adjustments and job
  work too. That's intended: where stock went is useful to them. The documents' values are `cost()`, masked without
  `cost:read`. An admin who wants counts kept to stores narrows `stock:read` on the roles screen.
- **Purchase prices are costs** (RAD-232, ADR-001 §7a): every rate, value, tax and total on purchase orders, goods receipts, supplier bills, returns and debit notes is `cost()`, and so are their audit columns. Setting or approving one needs `cost:read` (`cost_read_needed`); receiving, inspecting and posting a receipt is by quantity alone and doesn't. The PO and return prints need `cost:read`, and so does downloading a supplier's bill or credit note, which print their prices (`purchase_bill` and `supplier_credit` files, D-113). Job-work charges and the books' own figures stay as they are. This replaces RAD-136's reading that a document's figures are content.
- **None needs the second factor:** none moves money (D-19). A bill creates a payable, and paying it is M3-12's.
- **None is `allOnly`,** so the role-scope CHECK doesn't change.
- **The owner** reads and approves, and makes no day-to-day documents, as the role says.
- Every new error code is declared on each route it can reach (RAD-134's guard).

### 14. Who builds what, and the migrations

| Ticket | Session | Tables, settings and rows its migration adds |
|---|---|---|
| M4-01 | backend | `purchase_orders`, lines, `purchase_order_limits`; `purchasing.order_limit_default`; the `purchasing.order` series; the purchasing keys |
| M4-02 | backend-3 | `goods_receipts`, lines; the `purchasing.receipt` series; `inward:write`, `inward:qc`; the re-inspection transfer (§9) |
| M4-03 | backend | `purchase_bills`, lines, the duplicate index; the `purchase_bill` file kind; `purchasing.bill_tolerance_pct`; the `purchasing.bill` series; the `allocatable_documents` row; `bills:write`, `bills:approve` |
| M4-05 | backend-3 | `supplier_returns`, lines; the `purchasing.return` and `purchasing.debit_note` series; the `allocatable_documents` row; `supplier_returns:write` |
| M4-06 | backend-3 | `stock_transfers`, `stock_counts`, `stock_adjustments` and their lines; their three series; `stock:move`, `stock:count`, `stock:approve`; `stock:read`'s new records |
| M4-07 | backend-2 | `job_work_challans`, `job_work_receipts` and their lines; `locations.party_id`; `stock.job_work_return_days`; the two job work series; `job_work:write` |

- **Two writers never share a tables file.** Purchasing's tables split by family (`tables-orders.ts`,
  `tables-receipts.ts`, `tables-bills.ts`, `tables-returns.ts`), and stock's add `tables-moves.ts` (M4-06) and
  `tables-job-work.ts` (M4-07). Each is named in `TABLE_FILES` and the rest of the list in RAD-92's ruling.
- **Contracts and services split the same way,** as lib-sales does. lib-purchasing gets `contract/orders.ts`,
  `contract/receipts.ts`, `contract/bills.ts` and `contract/returns.ts`, and `services/` files to match. lib-stock
  gets `contract/moves.ts` (M4-06) and `contract/job-work.ts` (M4-07). Each ticket writes only its own files.
  `contract.ts` and `index.ts` only gain that ticket's export lines.
- **The shared registries are append-only lists:** lib-platform's `permissions.ts` and the permission manifest,
  lib-common's `STATE_TRANSITIONS`, `TABLE_FILES`, and E7's options. Each ticket only adds its own rows. When two
  PRs both add, the later one merges dev in and keeps both sides, as the merges since #294 have done. No ticket
  edits or reorders another's rows.
- **Migration numbers** come from the coordinator.
- **ADR-006's rows stay as they are.** Where this ADR adds a rule, the ticket that builds it adds its test against
  ADR-006's figures.

### 15. The tests each ticket owes

Beyond each document's own happy path and ADR-006's figures:
- **M4-01:**
  - a PO within the placer's limit is placed at once;
  - one above it waits for `purchasing:approve`, from someone other than its maker;
  - with no limit row, the default of 0 sends every PO for approval;
  - raising a placed PO's total above what was approved asks again;
  - deleting a pending draft closes its request.
- **M4-02:**
  - F2 exactly, accepted and rejected in one save;
  - a sold serial is refused `serial_sold`, and one in stock `serial_in_stock`;
  - batches: F21's receipt, and two suppliers' same lot as two batches;
  - receiving more than ordered is refused `over_ordered`;
  - a receipt in use can't be cancelled.
- **M4-03:**
  - F3 and both its variants;
  - the duplicate check: same supplier and number in one year refused; another supplier, or another year, allowed; a
    cancelled bill's number reusable;
  - a line 2.01% over its PO rate waits for `bills:approve`, while 2.00% posts;
  - the reject stays unbilled when only the accepted are billed;
  - a bill before the goods stays a draft until they're received;
  - a freight line is spread over the goods;
  - `total_mismatch` and `bill_file_required` are refused;
  - Goods Received Not Billed ends at exactly the unbilled amount.
- **M4-05:**
  - F4 and its billed variant;
  - a return splits unbilled first, then billed, against that receipt's own bill and not the latest;
  - the debit note is applied to its bill;
  - cancelling a return restores the rejects, the units and the bill's open amount.
- **M4-06:**
  - F13 and F14;
  - rejects to any place but another rejects place, a demo place included, are refused `needs_qc`, and pass to a
    sellable one as a re-inspection under `inward:qc`;
  - a transfer undone, and refused once the goods have moved on;
  - a transfer into a franchisee's store is refused `sell_to_franchise`, and one out of it posts;
  - a count listing an item twice merges into one line (RC-123);
  - a sale between `counted_at` and the approval is neither missed nor counted twice;
  - nothing posts until another person approves;
  - `serial_elsewhere` is refused.
- **M4-07:**
  - F16 exactly;
  - a serialised output with no serials is refused, and with them creates its units (RC-130);
  - `over_challan` is refused, and so is a challan from a rejects place (`needs_qc`);
  - a challan past `stock.job_work_return_days` is flagged;
  - an operations role sees charges but not stock values.

## Consequences

- Each M4 ticket has its states, guards, checks and keys fixed before it starts. The CA's answers to CA-04, CA-51 and
  CA-52 change rules or timing, not tables.
- A bill entered before its goods arrive stays a draft, with its file, until the receipt is posted: its lines have
  nothing to match yet. Flow 5's order (the bill recorded, then the goods) still works.
- Every PO is approved until a limit is set (§5). That's deliberate, and it's one admin edit to change.
- Counts post the difference taken at submission, so a count approved a day later is still right. A count submitted
  and never approved changes nothing.
- No quantity tolerance anywhere: extra goods need their own PO line. If that proves heavy, a tolerance is a setting
  to add, not a redesign.

## Alternatives considered

- **Post the bill at once, and correct later.** v1's way (RC-172). Rejected: a bill with no file and no match is what
  stranded the differences.
- **Match bills on the total only.** Simpler, but a high rate on one line hides under a low one on another. Per-line
  rates catch it, and the total check still catches a typo.
- **A debit note as a document of its own.** It would duplicate the return's lines and leave the two able to disagree.
  The billed part of the return is the debit note, with its own number.
- **Let a transfer move rejects back, with approval.** Approval checks who, not whether the goods are good. A
  re-inspection under the QC key records that someone looked.
- **Recompute a count's difference at approval.** It double-counts every sale made between counting and approving.
