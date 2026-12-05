CREATE TABLE "radcore"."part_waits" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"quantity" smallint NOT NULL,
	"expected_on" date,
	"status" text DEFAULT 'on_order' NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "ck_part_waits_quantity" CHECK ("radcore"."part_waits"."quantity" between 1 and 99),
	CONSTRAINT "ck_part_waits_status" CHECK ("radcore"."part_waits"."status" in ('on_order', 'received', 'cancelled')),
	CONSTRAINT "ck_part_waits_closed" CHECK (("radcore"."part_waits"."status" = 'on_order') = ("radcore"."part_waits"."closed_at" is null))
);
--> statement-breakpoint
ALTER TABLE "radcore"."job_parts" ADD COLUMN "transfer_id" uuid;--> statement-breakpoint
ALTER TABLE "radcore"."part_waits" ADD CONSTRAINT "part_waits_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "radcore"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."part_waits" ADD CONSTRAINT "part_waits_item_id_service_parts_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "radcore"."service_parts"("item_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_part_waits_job" ON "radcore"."part_waits" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "ix_part_waits_item" ON "radcore"."part_waits" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "ix_part_waits_open" ON "radcore"."part_waits" USING btree ("expected_on") WHERE "radcore"."part_waits"."closed_at" is null;--> statement-breakpoint
ALTER TABLE "radcore"."job_parts" ADD CONSTRAINT "job_parts_transfer_id_stock_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "radcore"."stock_transfers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_job_parts_transfer" ON "radcore"."job_parts" USING btree ("transfer_id");--> statement-breakpoint
-- RAD-185 (M6-W6; ADR-011 §2, §11): part orders are audited like the job (ADR-005 §5, §7c).
SELECT radcore.audit_attach('part_waits', keep => array['job_id', 'item_id', 'quantity', 'expected_on', 'status', 'closed_at']);
--> statement-breakpoint
SELECT radcore.audit_attach('job_parts', keep => array['job_id', 'item_id', 'quantity', 'transfer_id']);