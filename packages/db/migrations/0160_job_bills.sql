CREATE TABLE "radcore"."job_bills" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"delivery_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	CONSTRAINT "job_bills_invoiceId_unique" UNIQUE("invoice_id")
);
--> statement-breakpoint
ALTER TABLE "radcore"."job_bills" ADD CONSTRAINT "job_bills_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "radcore"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."job_bills" ADD CONSTRAINT "job_bills_order_id_sales_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "radcore"."sales_orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."job_bills" ADD CONSTRAINT "job_bills_delivery_id_deliveries_id_fk" FOREIGN KEY ("delivery_id") REFERENCES "radcore"."deliveries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."job_bills" ADD CONSTRAINT "job_bills_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "radcore"."invoices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_job_bills_job" ON "radcore"."job_bills" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "ix_job_bills_order" ON "radcore"."job_bills" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "ix_job_bills_delivery" ON "radcore"."job_bills" USING btree ("delivery_id");
--> statement-breakpoint
-- RAD-187 (M6-W8; ADR-011 §6). A job's bills are audited like the job (ADR-005 §5, §7c).
SELECT radcore.audit_attach('job_bills', keep => array['job_id', 'order_id', 'delivery_id', 'invoice_id']);
