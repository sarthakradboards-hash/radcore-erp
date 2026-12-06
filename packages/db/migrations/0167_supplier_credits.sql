CREATE TABLE "radcore"."supplier_credit_lines" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"credit_id" uuid NOT NULL,
	"line_no" smallint NOT NULL,
	"item_id" uuid NOT NULL,
	"qty" numeric(18, 3) NOT NULL,
	"rate" numeric(18, 6) NOT NULL,
	"gst_rate" numeric(9, 6) NOT NULL,
	"gst_rate_source" text NOT NULL,
	"taxable" numeric(18, 2) NOT NULL,
	"cgst" numeric(18, 2) NOT NULL,
	"sgst" numeric(18, 2) NOT NULL,
	"igst" numeric(18, 2) NOT NULL,
	"line_total" numeric(18, 2) NOT NULL,
	CONSTRAINT "ck_supplier_credit_lines_qty" CHECK ("radcore"."supplier_credit_lines"."qty" > 0 and "radcore"."supplier_credit_lines"."qty" <> 'NaN'),
	CONSTRAINT "ck_supplier_credit_lines_rate" CHECK ("radcore"."supplier_credit_lines"."rate" >= 0 and "radcore"."supplier_credit_lines"."rate" <> 'NaN'),
	CONSTRAINT "ck_supplier_credit_lines_gst_rate" CHECK ("radcore"."supplier_credit_lines"."gst_rate" between 0 and 100 and "radcore"."supplier_credit_lines"."gst_rate" <> 'NaN'),
	CONSTRAINT "ck_supplier_credit_lines_gst_rate_source" CHECK (char_length("radcore"."supplier_credit_lines"."gst_rate_source") <= 200),
	CONSTRAINT "ck_supplier_credit_lines_taxable" CHECK ("radcore"."supplier_credit_lines"."taxable" >= 0 and "radcore"."supplier_credit_lines"."taxable" <> 'NaN'),
	CONSTRAINT "ck_supplier_credit_lines_cgst" CHECK ("radcore"."supplier_credit_lines"."cgst" >= 0 and "radcore"."supplier_credit_lines"."cgst" <> 'NaN'),
	CONSTRAINT "ck_supplier_credit_lines_sgst" CHECK ("radcore"."supplier_credit_lines"."sgst" >= 0 and "radcore"."supplier_credit_lines"."sgst" <> 'NaN'),
	CONSTRAINT "ck_supplier_credit_lines_igst" CHECK ("radcore"."supplier_credit_lines"."igst" >= 0 and "radcore"."supplier_credit_lines"."igst" <> 'NaN'),
	CONSTRAINT "ck_supplier_credit_lines_line_total" CHECK ("radcore"."supplier_credit_lines"."line_total" >= 0 and "radcore"."supplier_credit_lines"."line_total" <> 'NaN')
);
--> statement-breakpoint
CREATE TABLE "radcore"."supplier_credits" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" text DEFAULT 'posted' NOT NULL,
	"party_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"note_number" text NOT NULL,
	"note_key" text GENERATED ALWAYS AS (upper(btrim(note_number))) STORED NOT NULL,
	"note_date" date NOT NULL,
	"note_fy" date GENERATED ALWAYS AS (make_date(extract(year from note_date)::int - (extract(month from note_date) < 4)::int, 4, 1)) STORED NOT NULL,
	"supplier_gstin" text,
	"file_id" uuid NOT NULL,
	"place_of_supply" text NOT NULL,
	"taxable" numeric(18, 2) NOT NULL,
	"cgst" numeric(18, 2) NOT NULL,
	"sgst" numeric(18, 2) NOT NULL,
	"igst" numeric(18, 2) NOT NULL,
	"round_off" numeric(18, 2) NOT NULL,
	"total" numeric(18, 2) NOT NULL,
	"posted_entry_id" uuid,
	CONSTRAINT "ck_supplier_credits_note_number" CHECK (char_length("radcore"."supplier_credits"."note_number") <= 40),
	CONSTRAINT "ck_supplier_credits_taxable" CHECK ("radcore"."supplier_credits"."taxable" >= 0 and "radcore"."supplier_credits"."taxable" <> 'NaN'),
	CONSTRAINT "ck_supplier_credits_cgst" CHECK ("radcore"."supplier_credits"."cgst" >= 0 and "radcore"."supplier_credits"."cgst" <> 'NaN'),
	CONSTRAINT "ck_supplier_credits_sgst" CHECK ("radcore"."supplier_credits"."sgst" >= 0 and "radcore"."supplier_credits"."sgst" <> 'NaN'),
	CONSTRAINT "ck_supplier_credits_igst" CHECK ("radcore"."supplier_credits"."igst" >= 0 and "radcore"."supplier_credits"."igst" <> 'NaN'),
	CONSTRAINT "ck_supplier_credits_round_off" CHECK ("radcore"."supplier_credits"."round_off" <> 'NaN'),
	CONSTRAINT "ck_supplier_credits_total" CHECK ("radcore"."supplier_credits"."total" >= 0 and "radcore"."supplier_credits"."total" <> 'NaN'),
	CONSTRAINT "ck_supplier_credits_status" CHECK ("radcore"."supplier_credits"."status" = 'posted'),
	CONSTRAINT "ck_supplier_credits_place" CHECK ("radcore"."supplier_credits"."place_of_supply" ~ '^[0-9]{2}$'),
	CONSTRAINT "ck_supplier_credits_identity" CHECK ("radcore"."supplier_credits"."total" = "radcore"."supplier_credits"."taxable" + "radcore"."supplier_credits"."cgst" + "radcore"."supplier_credits"."sgst" + "radcore"."supplier_credits"."igst" + "radcore"."supplier_credits"."round_off"
    and abs("radcore"."supplier_credits"."round_off") < 1 and "radcore"."supplier_credits"."cgst" = "radcore"."supplier_credits"."sgst" and ("radcore"."supplier_credits"."igst" = 0 or "radcore"."supplier_credits"."cgst" = 0))
);
--> statement-breakpoint
DROP VIEW "radcore"."gst_unpaid_credit";--> statement-breakpoint
DROP VIEW "radcore"."gst_inward_lines";--> statement-breakpoint
ALTER TABLE "radcore"."journal_entries" DROP CONSTRAINT "ck_journal_entries_kind";--> statement-breakpoint
ALTER TABLE "radcore"."files" DROP CONSTRAINT "ck_files_kind";--> statement-breakpoint
ALTER TABLE "radcore"."supplier_credit_lines" ADD CONSTRAINT "supplier_credit_lines_credit_id_supplier_credits_id_fk" FOREIGN KEY ("credit_id") REFERENCES "radcore"."supplier_credits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."supplier_credit_lines" ADD CONSTRAINT "supplier_credit_lines_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "radcore"."items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."supplier_credits" ADD CONSTRAINT "supplier_credits_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "radcore"."parties"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."supplier_credits" ADD CONSTRAINT "supplier_credits_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "radcore"."files"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."supplier_credits" ADD CONSTRAINT "supplier_credits_posted_entry_id_journal_entries_id_fk" FOREIGN KEY ("posted_entry_id") REFERENCES "radcore"."journal_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_supplier_credit_lines_line" ON "radcore"."supplier_credit_lines" USING btree ("credit_id","line_no");--> statement-breakpoint
CREATE INDEX "ix_supplier_credit_lines_item" ON "radcore"."supplier_credit_lines" USING btree ("item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_supplier_credits_note" ON "radcore"."supplier_credits" USING btree ("party_id","note_fy","note_key");--> statement-breakpoint
CREATE INDEX "ix_supplier_credits_file" ON "radcore"."supplier_credits" USING btree ("file_id");--> statement-breakpoint
CREATE INDEX "ix_supplier_credits_posted_entry" ON "radcore"."supplier_credits" USING btree ("posted_entry_id");--> statement-breakpoint
CREATE INDEX "ix_supplier_credits_date" ON "radcore"."supplier_credits" USING btree ("business_date","created_at","id");--> statement-breakpoint
ALTER TABLE "radcore"."journal_entries" ADD CONSTRAINT "ck_journal_entries_kind" CHECK ("radcore"."journal_entries"."kind" in ('opening', 'goods_receipt', 'purchase_bill', 'supplier_return', 'delivery', 'delivery_return', 'invoice', 'credit_note', 'payment_in', 'payment_out', 'expense', 'stock_transfer', 'stock_adjustment', 'job_work', 'revaluation', 'supplier_credit', 'salary_advance', 'payroll', 'payroll_payment', 'statutory_payment', 'tds_deposit', 'transfer', 'manual', 'year_close', 'bank_charge', 'gst_payment', 'gst_settlement'));--> statement-breakpoint
ALTER TABLE "radcore"."files" ADD CONSTRAINT "ck_files_kind" CHECK ("radcore"."files"."kind" in ('photo', 'resume', 'statement', 'import', 'item_picture', 'delivery_photo', 'delivery_note', 'purchase_bill', 'expense_bill', 'job_photo', 'job_signature', 'supplier_credit'));--> statement-breakpoint
CREATE VIEW "radcore"."gst_inward_lines" AS (with ours as (select state_code from radcore.company limit 1),
  base as (
    select 'purchase_bills' as document_table, b.id as document_id, l.id as line_id, b.status, b.business_date,
      ce.business_date as cancel_date, b.supplier_invoice_date, b.supplier_gstin is not null as registered, p.composition, p.overseas,
      p.state_code = (select state_code from ours) as intra_state, l.gst_rate, l.taxable, l.cgst, l.sgst, l.igst, l.rcm_cgst, l.rcm_sgst, l.rcm_igst,
      l.credit_cgst, l.credit_sgst, l.credit_igst, l.credit_reason
    from radcore.purchase_bills b join radcore.purchase_bill_lines l on l.bill_id = b.id join radcore.parties p on p.id = b.party_id
      left join radcore.journal_entries ce on ce.id = b.cancel_entry_id
    where b.status <> 'draft'
    union all
    select 'expenses', e.id, l.id, e.status, e.business_date, ce.business_date, e.supplier_invoice_date, e.supplier_gstin is not null,
      coalesce(p.composition, false), coalesce(p.overseas, false), coalesce(p.state_code, (select state_code from ours)) = (select state_code from ours),
      l.gst_rate, l.taxable, l.cgst, l.sgst, l.igst, l.rcm_cgst, l.rcm_sgst, l.rcm_igst, l.credit_cgst, l.credit_sgst, l.credit_igst, l.credit_reason
    from radcore.expenses e join radcore.expense_lines l on l.expense_id = e.id left join radcore.parties p on p.id = e.party_id
      left join radcore.journal_entries ce on ce.id = e.cancel_entry_id
    where e.status <> 'draft'
    union all
    -- A return's debit lowers what its bill line claimed: all its heads when the line claimed, none when it claimed nothing.
    select 'supplier_returns', r.id, d.id, r.status, r.business_date, coalesce(ce.business_date, (r.cancelled_at at time zone 'Asia/Kolkata')::date),
      b.supplier_invoice_date, b.supplier_gstin is not null, p.composition, p.overseas, p.state_code = (select state_code from ours),
      d.gst_rate, d.taxable, d.cgst, d.sgst, d.igst, null, null, null,
      case when bl.credit_reason is null then d.cgst else 0 end, case when bl.credit_reason is null then d.sgst else 0 end,
      case when bl.credit_reason is null then d.igst else 0 end, bl.credit_reason
    from radcore.supplier_returns r join radcore.supplier_return_debits d on d.return_id = r.id
      join radcore.purchase_bill_lines bl on bl.id = d.bill_line_id join radcore.purchase_bills b on b.id = d.bill_id
      join radcore.parties p on p.id = b.party_id left join radcore.journal_entries ce on ce.id = r.cancel_entry_id
    where r.status <> 'draft'
    union all
    -- A supplier's credit note (W12, ADR-011 §10) reverses its whole tax, as the note states it.
    select 'supplier_credits', c.id, l.id, c.status, c.business_date, null::date, c.note_date, c.supplier_gstin is not null, p.composition, p.overseas,
      p.state_code = (select state_code from ours), l.gst_rate, l.taxable, l.cgst, l.sgst, l.igst, null, null, null, l.cgst, l.sgst, l.igst, null
    from radcore.supplier_credits c join radcore.supplier_credit_lines l on l.credit_id = c.id join radcore.parties p on p.id = c.party_id)
  select document_table, document_id, line_id, business_date as document_date,
    case when document_table in ('supplier_returns', 'supplier_credits') then -1 else 1 end as sign, supplier_invoice_date, registered, composition, overseas, intra_state,
    gst_rate, taxable, cgst, sgst, igst, rcm_cgst, rcm_sgst, rcm_igst, credit_cgst, credit_sgst, credit_igst, credit_reason
  from base
  union all
  select document_table, document_id, line_id, cancel_date, case when document_table in ('supplier_returns', 'supplier_credits') then 1 else -1 end, supplier_invoice_date,
    registered, composition, overseas, intra_state, gst_rate, taxable, cgst, sgst, igst, rcm_cgst, rcm_sgst, rcm_igst, credit_cgst, credit_sgst,
    credit_igst, credit_reason
  from base where status = 'cancelled' and cancel_date is not null);--> statement-breakpoint
CREATE VIEW "radcore"."gst_unpaid_credit" AS (with claimed as (select document_table, document_id, sum(coalesce(credit_cgst, 0) + coalesce(credit_sgst, 0) + coalesce(credit_igst, 0)) as credit
    from radcore.gst_inward_lines where sign = 1 and document_table in ('purchase_bills', 'expenses') group by document_table, document_id),
  docs as (select 'purchase_bills' as document_table, id, number, business_date, supplier_invoice_date, party_id, total from radcore.purchase_bills where status = 'posted'
    union all
    select 'expenses', id, number, business_date, supplier_invoice_date, party_id, total from radcore.expenses where status = 'posted' and party_id is not null)
  select d.document_table, d.id as document_id, d.number, d.business_date, d.supplier_invoice_date as invoice_date, d.party_id, pa.name as party_name, d.total, coalesce(p.paid, 0) as paid,
    c.credit
  from docs d join claimed c on c.document_table = d.document_table and c.document_id = d.id and c.credit > 0
    join radcore.parties pa on pa.id = d.party_id
    left join radcore.v_document_paid p on p.document_table = d.document_table and p.document_id = d.id
  where d.total - coalesce(p.paid, 0) > 0);--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON radcore.gst_inward_lines FROM radcore_app;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON radcore.gst_unpaid_credit FROM radcore_app;--> statement-breakpoint
-- RAD-191 (W12; ADR-011 §10): a supplier's credit note posts Dr Creditors, Cr Cost of Goods Sold and the input GST reversed,
-- so it takes the party and gst control accounts, and 3B's filed-month door list, as a return's debit note does.
INSERT INTO radcore.posting_rules (control_kind, entry_kind) VALUES ('party', 'supplier_credit'), ('gst', 'supplier_credit');--> statement-breakpoint
CREATE OR REPLACE FUNCTION radcore.guard_journal_entry() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, radcore, pg_temp AS $$
DECLARE
  locked date;
  filed radcore.gst_filed_lock%ROWTYPE;
  original date;
BEGIN
  NEW.posted_at := now();
  NEW.tx_id := pg_current_xact_id()::text::bigint;
  SELECT locked_through INTO locked FROM radcore.period_lock WHERE id = 1;
  IF locked IS NOT NULL AND NEW.business_date <= locked
     AND NOT (NEW.kind = 'year_close' AND NEW.source_table = 'year_closes' AND EXISTS (
       SELECT 1 FROM radcore.year_closes c
       WHERE c.id = NEW.source_id AND NEW.business_date = (c.fy_start + interval '1 year' - interval '1 day')::date)) THEN
    RAISE EXCEPTION 'the books are locked through %, so nothing posts on %', locked, NEW.business_date USING ERRCODE = 'RA003';
  END IF;
  SELECT * INTO filed FROM radcore.gst_filed_lock WHERE id = 1;
  IF NEW.kind IN ('invoice', 'credit_note') AND filed.gstr1_through IS NOT NULL AND NEW.business_date <= filed.gstr1_through THEN
    RAISE EXCEPTION 'GSTR-1 is filed through %, so no % posts on %', filed.gstr1_through, NEW.kind, NEW.business_date USING ERRCODE = 'RA010';
  END IF;
  IF NEW.kind IN ('invoice', 'credit_note', 'purchase_bill', 'supplier_return', 'supplier_credit', 'expense', 'gst_payment', 'gst_settlement')
     AND filed.gstr3b_through IS NOT NULL
     AND NEW.business_date <= filed.gstr3b_through THEN
    RAISE EXCEPTION 'GSTR-3B is filed through %, so no % posts on %', filed.gstr3b_through, NEW.kind, NEW.business_date USING ERRCODE = 'RA010';
  END IF;
  IF NEW.reverses_entry_id IS NOT NULL AND NEW.kind IN ('invoice', 'credit_note') AND filed.gstr1_through IS NOT NULL THEN
    SELECT business_date INTO original FROM radcore.journal_entries WHERE id = NEW.reverses_entry_id;
    IF original <= filed.gstr1_through THEN
      RAISE EXCEPTION 'GSTR-1 is filed through %, so the % of % is corrected, not cancelled', filed.gstr1_through, NEW.kind, original
        USING ERRCODE = 'RA010';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- A credit note is written once; its posting sets posted_entry_id in the same save (as gst_payments, 0126).
REVOKE UPDATE, DELETE, TRUNCATE ON radcore.supplier_credits, radcore.supplier_credit_lines FROM radcore_app;--> statement-breakpoint
GRANT UPDATE (posted_entry_id) ON radcore.supplier_credits TO radcore_app;--> statement-breakpoint
SELECT radcore.audit_attach('supplier_credits', keep => array['status', 'party_id', 'business_date', 'note_number', 'note_key', 'note_date', 'note_fy', 'supplier_gstin',
  'file_id', 'place_of_supply', 'taxable', 'cgst', 'sgst', 'igst', 'round_off', 'total', 'posted_entry_id']);--> statement-breakpoint
SELECT radcore.audit_attach('supplier_credit_lines', keep => array['credit_id', 'line_no', 'item_id', 'qty', 'rate', 'gst_rate', 'gst_rate_source', 'taxable', 'cgst',
  'sgst', 'igst', 'line_total'], owner => 'credit_id', owner_table => 'supplier_credits');--> statement-breakpoint
-- A payable credit (ADR-005 §7a): applied to the supplier's bills by credit application. It's never cancelled, so the cancel guard
-- registration needs is attached and never fires.
CREATE TRIGGER guard_applied_cancel BEFORE UPDATE OF status ON radcore.supplier_credits
  FOR EACH ROW EXECUTE FUNCTION radcore.guard_applied_cancel();--> statement-breakpoint
INSERT INTO radcore.allocatable_documents (document_table, side, kind) VALUES ('supplier_credits', 'payable', 'credit');
