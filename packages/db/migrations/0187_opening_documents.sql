CREATE TABLE "radcore"."opening_bill_lines" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"line_no" smallint NOT NULL,
	"gst_rate" numeric(9, 6) NOT NULL,
	"taxable" numeric(18, 2) NOT NULL,
	"tax" numeric(18, 2) NOT NULL,
	"document_id" uuid NOT NULL,
	CONSTRAINT "ck_opening_bill_lines_gst_rate" CHECK ("radcore"."opening_bill_lines"."gst_rate" between 0 and 100 and "radcore"."opening_bill_lines"."gst_rate" <> 'NaN'),
	CONSTRAINT "ck_opening_bill_lines_taxable" CHECK ("radcore"."opening_bill_lines"."taxable" >= 0 and "radcore"."opening_bill_lines"."taxable" <> 'NaN'),
	CONSTRAINT "ck_opening_bill_lines_tax" CHECK ("radcore"."opening_bill_lines"."tax" >= 0 and "radcore"."opening_bill_lines"."tax" <> 'NaN')
);
--> statement-breakpoint
CREATE TABLE "radcore"."opening_bills" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" text DEFAULT 'posted' NOT NULL,
	"party_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"number" text NOT NULL,
	"document_date" date NOT NULL,
	"total" numeric(18, 2) NOT NULL,
	"posted_entry_id" uuid,
	"number_key" text GENERATED ALWAYS AS (upper(btrim(number))) STORED NOT NULL,
	"document_fy" date GENERATED ALWAYS AS (make_date(extract(year from document_date)::int - (extract(month from document_date) < 4)::int, 4, 1)) STORED NOT NULL,
	"due_date" date NOT NULL,
	"place_of_supply" text NOT NULL,
	CONSTRAINT "ck_opening_bills_number" CHECK (char_length("radcore"."opening_bills"."number") <= 40),
	CONSTRAINT "ck_opening_bills_total" CHECK ("radcore"."opening_bills"."total" >= 0 and "radcore"."opening_bills"."total" <> 'NaN'),
	CONSTRAINT "ck_opening_bills_status" CHECK ("radcore"."opening_bills"."status" = 'posted'),
	CONSTRAINT "ck_opening_bills_total_above_zero" CHECK ("radcore"."opening_bills"."total" > 0),
	CONSTRAINT "ck_opening_bills_number_given" CHECK (btrim("radcore"."opening_bills"."number") <> ''),
	CONSTRAINT "ck_opening_bills_place" CHECK ("radcore"."opening_bills"."place_of_supply" ~ '^[0-9]{2}$')
);
--> statement-breakpoint
CREATE TABLE "radcore"."opening_invoice_lines" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"line_no" smallint NOT NULL,
	"gst_rate" numeric(9, 6) NOT NULL,
	"taxable" numeric(18, 2) NOT NULL,
	"tax" numeric(18, 2) NOT NULL,
	"document_id" uuid NOT NULL,
	CONSTRAINT "ck_opening_invoice_lines_gst_rate" CHECK ("radcore"."opening_invoice_lines"."gst_rate" between 0 and 100 and "radcore"."opening_invoice_lines"."gst_rate" <> 'NaN'),
	CONSTRAINT "ck_opening_invoice_lines_taxable" CHECK ("radcore"."opening_invoice_lines"."taxable" >= 0 and "radcore"."opening_invoice_lines"."taxable" <> 'NaN'),
	CONSTRAINT "ck_opening_invoice_lines_tax" CHECK ("radcore"."opening_invoice_lines"."tax" >= 0 and "radcore"."opening_invoice_lines"."tax" <> 'NaN')
);
--> statement-breakpoint
CREATE TABLE "radcore"."opening_invoices" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" text DEFAULT 'posted' NOT NULL,
	"party_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"number" text NOT NULL,
	"document_date" date NOT NULL,
	"total" numeric(18, 2) NOT NULL,
	"posted_entry_id" uuid,
	"number_key" text GENERATED ALWAYS AS (upper(btrim(number))) STORED NOT NULL,
	"document_fy" date GENERATED ALWAYS AS (make_date(extract(year from document_date)::int - (extract(month from document_date) < 4)::int, 4, 1)) STORED NOT NULL,
	"due_date" date NOT NULL,
	"place_of_supply" text NOT NULL,
	CONSTRAINT "ck_opening_invoices_number" CHECK (char_length("radcore"."opening_invoices"."number") <= 40),
	CONSTRAINT "ck_opening_invoices_total" CHECK ("radcore"."opening_invoices"."total" >= 0 and "radcore"."opening_invoices"."total" <> 'NaN'),
	CONSTRAINT "ck_opening_invoices_status" CHECK ("radcore"."opening_invoices"."status" = 'posted'),
	CONSTRAINT "ck_opening_invoices_total_above_zero" CHECK ("radcore"."opening_invoices"."total" > 0),
	CONSTRAINT "ck_opening_invoices_number_given" CHECK (btrim("radcore"."opening_invoices"."number") <> ''),
	CONSTRAINT "ck_opening_invoices_place" CHECK ("radcore"."opening_invoices"."place_of_supply" ~ '^[0-9]{2}$')
);
--> statement-breakpoint
CREATE TABLE "radcore"."opening_payments" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" text DEFAULT 'posted' NOT NULL,
	"party_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"number" text NOT NULL,
	"document_date" date NOT NULL,
	"total" numeric(18, 2) NOT NULL,
	"posted_entry_id" uuid,
	CONSTRAINT "ck_opening_payments_number" CHECK (char_length("radcore"."opening_payments"."number") <= 40),
	CONSTRAINT "ck_opening_payments_total" CHECK ("radcore"."opening_payments"."total" >= 0 and "radcore"."opening_payments"."total" <> 'NaN'),
	CONSTRAINT "ck_opening_payments_status" CHECK ("radcore"."opening_payments"."status" = 'posted'),
	CONSTRAINT "ck_opening_payments_total_above_zero" CHECK ("radcore"."opening_payments"."total" > 0),
	CONSTRAINT "ck_opening_payments_number_given" CHECK (btrim("radcore"."opening_payments"."number") <> '')
);
--> statement-breakpoint
CREATE TABLE "radcore"."opening_receipts" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" text DEFAULT 'posted' NOT NULL,
	"party_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"number" text NOT NULL,
	"document_date" date NOT NULL,
	"total" numeric(18, 2) NOT NULL,
	"posted_entry_id" uuid,
	CONSTRAINT "ck_opening_receipts_number" CHECK (char_length("radcore"."opening_receipts"."number") <= 40),
	CONSTRAINT "ck_opening_receipts_total" CHECK ("radcore"."opening_receipts"."total" >= 0 and "radcore"."opening_receipts"."total" <> 'NaN'),
	CONSTRAINT "ck_opening_receipts_status" CHECK ("radcore"."opening_receipts"."status" = 'posted'),
	CONSTRAINT "ck_opening_receipts_total_above_zero" CHECK ("radcore"."opening_receipts"."total" > 0),
	CONSTRAINT "ck_opening_receipts_number_given" CHECK (btrim("radcore"."opening_receipts"."number") <> '')
);
--> statement-breakpoint
DROP VIEW "radcore"."v_open_bills";--> statement-breakpoint
DROP VIEW "radcore"."v_sales_document_refs";--> statement-breakpoint
ALTER TABLE "radcore"."opening_bill_lines" ADD CONSTRAINT "opening_bill_lines_document_id_opening_bills_id_fk" FOREIGN KEY ("document_id") REFERENCES "radcore"."opening_bills"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."opening_bills" ADD CONSTRAINT "opening_bills_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "radcore"."parties"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."opening_bills" ADD CONSTRAINT "opening_bills_posted_entry_id_journal_entries_id_fk" FOREIGN KEY ("posted_entry_id") REFERENCES "radcore"."journal_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."opening_invoice_lines" ADD CONSTRAINT "opening_invoice_lines_document_id_opening_invoices_id_fk" FOREIGN KEY ("document_id") REFERENCES "radcore"."opening_invoices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."opening_invoices" ADD CONSTRAINT "opening_invoices_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "radcore"."parties"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."opening_invoices" ADD CONSTRAINT "opening_invoices_posted_entry_id_journal_entries_id_fk" FOREIGN KEY ("posted_entry_id") REFERENCES "radcore"."journal_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."opening_payments" ADD CONSTRAINT "opening_payments_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "radcore"."parties"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."opening_payments" ADD CONSTRAINT "opening_payments_posted_entry_id_journal_entries_id_fk" FOREIGN KEY ("posted_entry_id") REFERENCES "radcore"."journal_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."opening_receipts" ADD CONSTRAINT "opening_receipts_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "radcore"."parties"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."opening_receipts" ADD CONSTRAINT "opening_receipts_posted_entry_id_journal_entries_id_fk" FOREIGN KEY ("posted_entry_id") REFERENCES "radcore"."journal_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_opening_bill_lines_rate" ON "radcore"."opening_bill_lines" USING btree ("document_id","gst_rate");--> statement-breakpoint
CREATE INDEX "ix_opening_bills_party" ON "radcore"."opening_bills" USING btree ("party_id");--> statement-breakpoint
CREATE INDEX "ix_opening_bills_entry" ON "radcore"."opening_bills" USING btree ("posted_entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_opening_bills_number" ON "radcore"."opening_bills" USING btree ("party_id","document_fy","number_key");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_opening_invoice_lines_rate" ON "radcore"."opening_invoice_lines" USING btree ("document_id","gst_rate");--> statement-breakpoint
CREATE INDEX "ix_opening_invoices_party" ON "radcore"."opening_invoices" USING btree ("party_id");--> statement-breakpoint
CREATE INDEX "ix_opening_invoices_entry" ON "radcore"."opening_invoices" USING btree ("posted_entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_opening_invoices_number" ON "radcore"."opening_invoices" USING btree ("document_fy","number_key");--> statement-breakpoint
CREATE INDEX "ix_opening_payments_party" ON "radcore"."opening_payments" USING btree ("party_id");--> statement-breakpoint
CREATE INDEX "ix_opening_payments_entry" ON "radcore"."opening_payments" USING btree ("posted_entry_id");--> statement-breakpoint
CREATE INDEX "ix_opening_receipts_party" ON "radcore"."opening_receipts" USING btree ("party_id");--> statement-breakpoint
CREATE INDEX "ix_opening_receipts_entry" ON "radcore"."opening_receipts" USING btree ("posted_entry_id");--> statement-breakpoint
CREATE VIEW "radcore"."v_opening_documents" AS (select 'opening_invoices'::text as document_table, id as document_id, 'invoice'::text as type, party_id, number,
    document_date, due_date, place_of_supply, total as amount from radcore.opening_invoices
  union all
  select 'opening_bills', id, 'bill', party_id, number, document_date, due_date, place_of_supply, total from radcore.opening_bills
  union all
  select 'opening_receipts', id, 'receipt', party_id, number, document_date, null::date, null::text, total from radcore.opening_receipts
  union all
  select 'opening_payments', id, 'payment', party_id, number, document_date, null::date, null::text, total from radcore.opening_payments);--> statement-breakpoint
CREATE VIEW "radcore"."v_open_bills" AS (select b.party_id, b.side, b.document_table, b.document_id, coalesce(o.document_date, b.bill_date) as bill_date,
    coalesce(o.due_date, b.bill_date + coalesce(p.credit_days, (select (s.value #>> '{}')::int from radcore.settings s
      where s.key = 'accounts.default_credit_days'), 0)) as due_date,
    b.amount, coalesce(d.paid, 0) as paid, b.amount - coalesce(d.paid, 0) as open
  from (select l.party_id, ad.side, e.source_table as document_table, e.source_id as document_id, min(l.business_date) as bill_date,
      sum(case ad.side when 'receivable' then l.debit else l.credit end) as amount
    from radcore.journal_lines l
    join radcore.journal_entries e on e.id = l.entry_id
    join radcore.accounts a on a.id = l.account_id
    join radcore.allocatable_documents ad on ad.document_table = e.source_table and ad.kind = 'charge'
      and a.system_key = case ad.side when 'receivable' then 'debtors' else 'creditors' end
    where l.party_id is not null and e.reverses_entry_id is null
      and not exists (select 1 from radcore.journal_entries r where r.reverses_entry_id = e.id)
    group by l.party_id, ad.side, e.source_table, e.source_id) b
  join radcore.parties p on p.id = b.party_id
  -- An opening invoice or bill is aged by Vyapar's own dates, not its opening entry's (RAD-166).
  left join radcore.v_opening_documents o on o.document_table = b.document_table and o.document_id = b.document_id
  left join radcore.v_document_paid d on d.document_table = b.document_table and d.document_id = b.document_id
  where b.amount - coalesce(d.paid, 0) > 0);--> statement-breakpoint
CREATE VIEW "radcore"."v_sales_document_refs" AS (select 'invoices'::text as document_table, i.id as document_id, i.number, i.business_date
  from radcore.invoices i where i.status <> 'draft'
  union all
  select 'credit_notes'::text, c.id, c.number, c.business_date from radcore.credit_notes c where c.status <> 'draft'
  union all
  select o.document_table, o.document_id, o.number, o.document_date from radcore.v_opening_documents o);
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON radcore.v_open_bills, radcore.v_sales_document_refs, radcore.v_opening_documents FROM radcore_app;
--> statement-breakpoint
-- RAD-166 (ADR-009 §14): an opening document is written once; its posting sets posted_entry_id in the same save (as
-- supplier_credits, 0167). Nothing cancels one, so the cancel guard registration needs is attached and never fires.
REVOKE UPDATE, DELETE, TRUNCATE ON radcore.opening_invoices, radcore.opening_invoice_lines, radcore.opening_bills, radcore.opening_bill_lines,
  radcore.opening_receipts, radcore.opening_payments FROM radcore_app;
--> statement-breakpoint
GRANT UPDATE (posted_entry_id) ON radcore.opening_invoices, radcore.opening_bills, radcore.opening_receipts, radcore.opening_payments TO radcore_app;
--> statement-breakpoint
CREATE TRIGGER guard_applied_cancel BEFORE UPDATE OF status ON radcore.opening_invoices FOR EACH ROW EXECUTE FUNCTION radcore.guard_applied_cancel();
--> statement-breakpoint
CREATE TRIGGER guard_applied_cancel BEFORE UPDATE OF status ON radcore.opening_bills FOR EACH ROW EXECUTE FUNCTION radcore.guard_applied_cancel();
--> statement-breakpoint
CREATE TRIGGER guard_applied_cancel BEFORE UPDATE OF status ON radcore.opening_receipts FOR EACH ROW EXECUTE FUNCTION radcore.guard_applied_cancel();
--> statement-breakpoint
CREATE TRIGGER guard_applied_cancel BEFORE UPDATE OF status ON radcore.opening_payments FOR EACH ROW EXECUTE FUNCTION radcore.guard_applied_cancel();
--> statement-breakpoint
INSERT INTO radcore.allocatable_documents (document_table, side, kind) VALUES ('opening_invoices', 'receivable', 'charge'),
  ('opening_bills', 'payable', 'charge'), ('opening_receipts', 'receivable', 'credit'), ('opening_payments', 'payable', 'credit');
--> statement-breakpoint
SELECT radcore.audit_attach(t, keep => array['status', 'party_id', 'business_date', 'number', 'number_key', 'document_date', 'document_fy', 'due_date',
  'place_of_supply', 'total', 'posted_entry_id']) FROM unnest(array['opening_invoices', 'opening_bills']) AS t;
--> statement-breakpoint
SELECT radcore.audit_attach(t, keep => array['status', 'party_id', 'business_date', 'number', 'document_date', 'total', 'posted_entry_id'])
  FROM unnest(array['opening_receipts', 'opening_payments']) AS t;
--> statement-breakpoint
SELECT radcore.audit_attach('opening_invoice_lines', keep => array['document_id', 'line_no', 'gst_rate', 'taxable', 'tax'], owner => 'document_id', owner_table => 'opening_invoices');
--> statement-breakpoint
SELECT radcore.audit_attach('opening_bill_lines', keep => array['document_id', 'line_no', 'gst_rate', 'taxable', 'tax'], owner => 'document_id', owner_table => 'opening_bills');
