DROP INDEX "radcore"."ix_invoice_amendments_invoice";--> statement-breakpoint
-- Each invoice's amendments numbered 1, 2, … in the order they were made (auditor-2 on #477), any made before this, by
-- their start and id; then the column holds it from the service, under the invoice's lock.
ALTER TABLE "radcore"."invoice_amendments" ADD COLUMN "amendment_no" integer;--> statement-breakpoint
SELECT set_config('app.principal', 'system:migrate', true);--> statement-breakpoint
UPDATE radcore.invoice_amendments a SET amendment_no = n.no FROM (SELECT id, row_number() OVER (PARTITION BY invoice_id ORDER BY created_at, id) AS no
  FROM radcore.invoice_amendments) n WHERE n.id = a.id;--> statement-breakpoint
ALTER TABLE "radcore"."invoice_amendments" ALTER COLUMN "amendment_no" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_invoice_amendments_no" ON "radcore"."invoice_amendments" USING btree ("invoice_id","amendment_no");--> statement-breakpoint
ALTER TABLE "radcore"."invoice_amendments" ADD CONSTRAINT "ck_invoice_amendments_amendment_no" CHECK ("radcore"."invoice_amendments"."amendment_no" > 0);--> statement-breakpoint
CREATE VIEW "radcore"."gst_invoice_amendments" AS (select invoice_id, amendment_no, business_date, old_gstin, new_gstin from radcore.invoice_amendments);--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON radcore.gst_invoice_amendments FROM radcore_app;--> statement-breakpoint
SELECT radcore.audit_attach('invoice_amendments', keep => array['invoice_id', 'amendment_no', 'business_date', 'old_gstin', 'new_gstin', 'reason']);
