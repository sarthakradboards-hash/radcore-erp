CREATE TABLE "radcore"."gst_payments" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"business_date" date NOT NULL,
	"cpin" text NOT NULL,
	"cin" text,
	"account_id" uuid NOT NULL,
	"igst" numeric(18, 2) NOT NULL,
	"cgst" numeric(18, 2) NOT NULL,
	"sgst" numeric(18, 2) NOT NULL,
	"cess" numeric(18, 2) NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"posted_entry_id" uuid,
	CONSTRAINT "ck_gst_payments_igst" CHECK ("radcore"."gst_payments"."igst" >= 0 and "radcore"."gst_payments"."igst" <> 'NaN'),
	CONSTRAINT "ck_gst_payments_cgst" CHECK ("radcore"."gst_payments"."cgst" >= 0 and "radcore"."gst_payments"."cgst" <> 'NaN'),
	CONSTRAINT "ck_gst_payments_sgst" CHECK ("radcore"."gst_payments"."sgst" >= 0 and "radcore"."gst_payments"."sgst" <> 'NaN'),
	CONSTRAINT "ck_gst_payments_cess" CHECK ("radcore"."gst_payments"."cess" >= 0 and "radcore"."gst_payments"."cess" <> 'NaN'),
	CONSTRAINT "ck_gst_payments_amount" CHECK ("radcore"."gst_payments"."amount" >= 0 and "radcore"."gst_payments"."amount" <> 'NaN'),
	CONSTRAINT "ck_gst_payments_cpin" CHECK ("radcore"."gst_payments"."cpin" ~ '^[0-9]{14}$'),
	CONSTRAINT "ck_gst_payments_cin" CHECK ("radcore"."gst_payments"."cin" is null or "radcore"."gst_payments"."cin" ~ '^[0-9]{14}[A-Z0-9]{4}$'),
	CONSTRAINT "ck_gst_payments_heads" CHECK ("radcore"."gst_payments"."amount" = "radcore"."gst_payments"."igst" + "radcore"."gst_payments"."cgst" + "radcore"."gst_payments"."sgst" + "radcore"."gst_payments"."cess" and "radcore"."gst_payments"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "radcore"."journal_entries" DROP CONSTRAINT "ck_journal_entries_kind";--> statement-breakpoint
ALTER TABLE "radcore"."gst_payments" ADD CONSTRAINT "gst_payments_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "radcore"."accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."gst_payments" ADD CONSTRAINT "gst_payments_posted_entry_id_journal_entries_id_fk" FOREIGN KEY ("posted_entry_id") REFERENCES "radcore"."journal_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_gst_payments_number" ON "radcore"."gst_payments" USING btree ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_gst_payments_cpin" ON "radcore"."gst_payments" USING btree ("cpin");--> statement-breakpoint
CREATE INDEX "ix_gst_payments_account" ON "radcore"."gst_payments" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "ix_gst_payments_entry" ON "radcore"."gst_payments" USING btree ("posted_entry_id");--> statement-breakpoint
CREATE INDEX "ix_gst_payments_page" ON "radcore"."gst_payments" USING btree ("business_date","created_at","id");--> statement-breakpoint
ALTER TABLE "radcore"."journal_entries" ADD CONSTRAINT "ck_journal_entries_kind" CHECK ("radcore"."journal_entries"."kind" in ('opening', 'goods_receipt', 'purchase_bill', 'supplier_return', 'delivery', 'delivery_return', 'invoice', 'credit_note', 'payment_in', 'payment_out', 'expense', 'stock_transfer', 'stock_adjustment', 'job_work', 'revaluation', 'salary_advance', 'payroll', 'payroll_payment', 'statutory_payment', 'tds_deposit', 'transfer', 'manual', 'year_close', 'bank_charge', 'gst_payment', 'gst_settlement'));
--> statement-breakpoint
-- RAD-164 (ADR-010 §8): GST payments and settlements post to the gst control accounts, and 3B's filed-month door list
-- takes them, so a later filing locks them. The rest of the guard is as 0116_filed_month_lock left it.
INSERT INTO radcore.posting_rules (control_kind, entry_kind) VALUES ('gst', 'gst_payment'), ('gst', 'gst_settlement');--> statement-breakpoint
INSERT INTO radcore.accounts (system_key, name, type, control_kind) VALUES
  ('gst_cash_ledger', 'GST Cash Ledger', 'asset', 'gst'),
  ('gst_interest', 'GST Interest', 'expense', 'none'),
  ('gst_late_fee', 'GST Late Fee', 'expense', 'none');--> statement-breakpoint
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
  IF NEW.kind IN ('invoice', 'credit_note', 'purchase_bill', 'supplier_return', 'expense', 'gst_payment', 'gst_settlement')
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
-- A payment is written once; its posting sets posted_entry_id in the same save (as tds_deposits, 0114).
REVOKE UPDATE, DELETE, TRUNCATE ON radcore.gst_payments FROM radcore_app;--> statement-breakpoint
GRANT UPDATE (posted_entry_id) ON radcore.gst_payments TO radcore_app;--> statement-breakpoint
SELECT radcore.audit_attach('gst_payments', keep => array['number', 'business_date', 'cpin', 'cin', 'account_id', 'igst', 'cgst', 'sgst', 'cess',
  'amount', 'posted_entry_id']);
