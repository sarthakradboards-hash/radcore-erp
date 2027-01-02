CREATE TABLE "radcore"."unit_swaps" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"delivery_line_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"serial_out" text NOT NULL,
	"serial_in" text NOT NULL,
	"batch_out_id" uuid,
	"batch_in_id" uuid,
	"reason" text NOT NULL,
	"applied_at" timestamp with time zone,
	"applied_on" date,
	"posted_entry_id" uuid,
	CONSTRAINT "ck_unit_swaps_serial_out" CHECK (char_length("radcore"."unit_swaps"."serial_out") <= 60),
	CONSTRAINT "ck_unit_swaps_serial_in" CHECK (char_length("radcore"."unit_swaps"."serial_in") <= 60),
	CONSTRAINT "ck_unit_swaps_reason" CHECK (char_length("radcore"."unit_swaps"."reason") <= 500)
);
--> statement-breakpoint
ALTER TABLE "radcore"."journal_entries" DROP CONSTRAINT "ck_journal_entries_kind";--> statement-breakpoint
ALTER TABLE "radcore"."unit_swaps" ADD CONSTRAINT "unit_swaps_delivery_line_id_delivery_lines_id_fk" FOREIGN KEY ("delivery_line_id") REFERENCES "radcore"."delivery_lines"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."unit_swaps" ADD CONSTRAINT "unit_swaps_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "radcore"."invoices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."unit_swaps" ADD CONSTRAINT "unit_swaps_posted_entry_id_journal_entries_id_fk" FOREIGN KEY ("posted_entry_id") REFERENCES "radcore"."journal_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_unit_swaps_delivery_line" ON "radcore"."unit_swaps" USING btree ("delivery_line_id");--> statement-breakpoint
CREATE INDEX "ix_unit_swaps_invoice" ON "radcore"."unit_swaps" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "ix_unit_swaps_entry" ON "radcore"."unit_swaps" USING btree ("posted_entry_id");--> statement-breakpoint
ALTER TABLE "radcore"."journal_entries" ADD CONSTRAINT "ck_journal_entries_kind" CHECK ("radcore"."journal_entries"."kind" in ('opening', 'goods_receipt', 'purchase_bill', 'supplier_return', 'delivery', 'delivery_return', 'invoice', 'credit_note', 'payment_in', 'payment_out', 'expense', 'stock_transfer', 'stock_adjustment', 'job_work', 'revaluation', 'supplier_credit', 'salary_advance', 'payroll', 'payroll_payment', 'statutory_payment', 'tds_deposit', 'transfer', 'manual', 'year_close', 'bank_charge', 'gst_payment', 'gst_settlement', 'unit_swap'));--> statement-breakpoint
CREATE VIEW "radcore"."v_unit_swap_bills" AS (select s.id as swap_id, i.id as invoice_id, i.number, i.party_id
  from radcore.unit_swaps s join radcore.invoices i on i.id = s.invoice_id where s.applied_at is not null);--> statement-breakpoint
-- RAD-24's rule for a view's migration: no writing through a view, since a simple view writes as its owner.
REVOKE INSERT, UPDATE, DELETE ON "radcore"."v_unit_swap_bills" FROM radcore_app;
--> statement-breakpoint
-- D-068: a swap is asked for once, then only applied.
REVOKE UPDATE, DELETE, TRUNCATE ON radcore.unit_swaps FROM radcore_app;--> statement-breakpoint
GRANT UPDATE (invoice_id, applied_at, applied_on, posted_entry_id) ON radcore.unit_swaps TO radcore_app;--> statement-breakpoint
SELECT radcore.audit_attach('unit_swaps', keep => array['delivery_line_id', 'invoice_id', 'serial_out', 'serial_in', 'batch_out_id', 'batch_in_id',
  'reason', 'applied_at', 'applied_on', 'posted_entry_id']);--> statement-breakpoint
INSERT INTO radcore.posting_rules (control_kind, entry_kind) VALUES ('stock', 'unit_swap');
