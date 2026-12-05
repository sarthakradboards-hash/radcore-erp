CREATE TABLE "radcore"."estimate_lines" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"estimate_id" uuid NOT NULL,
	"line_no" smallint NOT NULL,
	"kind" text NOT NULL,
	"item_id" uuid,
	"description" text,
	"quantity" smallint NOT NULL,
	"rate" numeric(18, 6) NOT NULL,
	"warranty" boolean DEFAULT false NOT NULL,
	CONSTRAINT "ck_estimate_lines_description" CHECK (char_length("radcore"."estimate_lines"."description") <= 100),
	CONSTRAINT "ck_estimate_lines_rate" CHECK ("radcore"."estimate_lines"."rate" >= 0 and "radcore"."estimate_lines"."rate" <> 'NaN'),
	CONSTRAINT "ck_estimate_lines_kind" CHECK (("radcore"."estimate_lines"."kind" = 'part' and "radcore"."estimate_lines"."item_id" is not null) or ("radcore"."estimate_lines"."kind" = 'service' and "radcore"."estimate_lines"."description" is not null)),
	CONSTRAINT "ck_estimate_lines_quantity" CHECK ("radcore"."estimate_lines"."quantity" between 1 and 99),
	CONSTRAINT "ck_estimate_lines_warranty" CHECK (not "radcore"."estimate_lines"."warranty" or "radcore"."estimate_lines"."rate" = 0)
);
--> statement-breakpoint
CREATE TABLE "radcore"."estimates" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"version" smallint NOT NULL,
	"status" text NOT NULL,
	"hash" text,
	"sent_at" timestamp with time zone,
	"answered_at" timestamp with time zone,
	"answered_how" text,
	"decline_reason" text,
	CONSTRAINT "ck_estimates_decline_reason" CHECK (char_length("radcore"."estimates"."decline_reason") <= 500),
	CONSTRAINT "ck_estimates_status" CHECK ("radcore"."estimates"."status" in ('draft', 'sent', 'approved', 'declined', 'superseded')),
	CONSTRAINT "ck_estimates_how" CHECK ("radcore"."estimates"."answered_how" in ('phone', 'in_person', 'link')),
	CONSTRAINT "ck_estimates_sent" CHECK (("radcore"."estimates"."status" = 'draft') = ("radcore"."estimates"."hash" is null))
);
--> statement-breakpoint
ALTER TABLE "radcore"."estimate_lines" ADD CONSTRAINT "estimate_lines_estimate_id_estimates_id_fk" FOREIGN KEY ("estimate_id") REFERENCES "radcore"."estimates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."estimate_lines" ADD CONSTRAINT "estimate_lines_item_id_service_parts_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "radcore"."service_parts"("item_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."estimates" ADD CONSTRAINT "estimates_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "radcore"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_estimate_lines_no" ON "radcore"."estimate_lines" USING btree ("estimate_id","line_no");--> statement-breakpoint
CREATE INDEX "ix_estimate_lines_item" ON "radcore"."estimate_lines" USING btree ("item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_estimates_job_version" ON "radcore"."estimates" USING btree ("job_id","version");
--> statement-breakpoint
-- RAD-184 (M6-W5; ADR-011 §7, §11): estimates are audited like the job (ADR-005 §5, §7c).
SELECT radcore.audit_attach('estimates', keep => array['job_id', 'version', 'status', 'sent_at', 'answered_at', 'answered_how', 'decline_reason'], redact => array['hash']);
--> statement-breakpoint
SELECT radcore.audit_attach('estimate_lines', keep => array['estimate_id', 'line_no', 'kind', 'item_id', 'description', 'quantity', 'rate', 'warranty']);
