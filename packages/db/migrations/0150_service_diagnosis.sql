CREATE TABLE "radcore"."job_checks" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"job_id" uuid NOT NULL,
	"product_type_id" uuid NOT NULL,
	"text" text NOT NULL,
	"ok" boolean NOT NULL,
	CONSTRAINT "job_checks_job_id_product_type_id_text_pk" PRIMARY KEY("job_id","product_type_id","text"),
	CONSTRAINT "ck_job_checks_text" CHECK (char_length("radcore"."job_checks"."text") <= 60)
);
--> statement-breakpoint
CREATE TABLE "radcore"."job_diagnoses" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"job_id" uuid PRIMARY KEY NOT NULL,
	"note" text NOT NULL,
	CONSTRAINT "ck_job_diagnoses_note" CHECK (char_length("radcore"."job_diagnoses"."note") <= 2000)
);
--> statement-breakpoint
CREATE TABLE "radcore"."job_parts" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"quantity" smallint NOT NULL,
	CONSTRAINT "ck_job_parts_quantity" CHECK ("radcore"."job_parts"."quantity" between 1 and 99)
);
--> statement-breakpoint
ALTER TABLE "radcore"."checklist_items" ADD COLUMN "text_key" text GENERATED ALWAYS AS (lower(btrim(text))) STORED NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."jobs" ADD COLUMN "outcome" text;--> statement-breakpoint
ALTER TABLE "radcore"."job_checks" ADD CONSTRAINT "job_checks_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "radcore"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."job_checks" ADD CONSTRAINT "job_checks_product_type_id_product_types_id_fk" FOREIGN KEY ("product_type_id") REFERENCES "radcore"."product_types"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."job_diagnoses" ADD CONSTRAINT "job_diagnoses_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "radcore"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."job_parts" ADD CONSTRAINT "job_parts_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "radcore"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."job_parts" ADD CONSTRAINT "job_parts_item_id_service_parts_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "radcore"."service_parts"("item_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_job_checks_product_type" ON "radcore"."job_checks" USING btree ("product_type_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_job_parts_job_item" ON "radcore"."job_parts" USING btree ("job_id","item_id");--> statement-breakpoint
CREATE INDEX "ix_job_parts_item" ON "radcore"."job_parts" USING btree ("item_id");--> statement-breakpoint
-- A database that already holds two checks of one text (ignoring case and outer spaces) would fail the unique index below, so the
-- later ones are renamed first: "Battery" and "battery " become "Battery" and "battery (2)".
DO $$
BEGIN
	PERFORM set_config('app.principal', 'system:migration-0150', true);
	UPDATE "radcore"."checklist_items" c SET "text" = left(btrim(c."text"), 54) || ' (' || d.n || ')'
	FROM (SELECT "product_type_id", "position", row_number() OVER (PARTITION BY "product_type_id", "text_key" ORDER BY "position") AS n
		FROM "radcore"."checklist_items") d
	WHERE d."product_type_id" = c."product_type_id" AND d."position" = c."position" AND d.n > 1;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX "ux_checklist_items_text" ON "radcore"."checklist_items" USING btree ("product_type_id","text_key");--> statement-breakpoint
ALTER TABLE "radcore"."jobs" ADD CONSTRAINT "ck_jobs_outcome" CHECK (("radcore"."jobs"."outcome" is not null) = ("radcore"."jobs"."status" in ('ready', 'handed_back', 'returned'))
    and ("radcore"."jobs"."outcome" is null or "radcore"."jobs"."outcome" in ('repaired', 'not_repaired')));
--> statement-breakpoint
-- RAD-183 (M6-W4; ADR-011 §11): the diagnosis, audited as the job is (ADR-005 §5, §7c). `outcome` joins the job's kept columns.
SELECT radcore.audit_attach('jobs', keep => array['number', 'status', 'party_id', 'item_id', 'model_text', 'product_type_id', 'serial_no', 'unit_id', 'colour', 'issue', 'note',
  'items_left', 'warranty', 'sold_on', 'warranty_reason', 'technician_id', 'technician_seen_at', 'outcome']);
--> statement-breakpoint
SELECT radcore.audit_attach('job_checks', keep => array['job_id', 'product_type_id', 'text', 'ok']);
--> statement-breakpoint
SELECT radcore.audit_attach('job_parts', keep => array['job_id', 'item_id', 'quantity']);
--> statement-breakpoint
SELECT radcore.audit_attach('job_diagnoses', keep => array['job_id', 'note']);
--> statement-breakpoint
SELECT radcore.audit_attach('checklist_items', keep => array['text', 'text_key']);
