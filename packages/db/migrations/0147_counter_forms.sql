CREATE TABLE "radcore"."counter_form_details" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"job_id" uuid PRIMARY KEY NOT NULL,
	"reference" text NOT NULL,
	"name" text NOT NULL,
	"phone" text NOT NULL,
	"email" text,
	"city" text,
	"pincode" text,
	CONSTRAINT "counter_form_details_reference_unique" UNIQUE("reference"),
	CONSTRAINT "ck_counter_form_details_reference" CHECK (char_length("radcore"."counter_form_details"."reference") <= 8),
	CONSTRAINT "ck_counter_form_details_name" CHECK (char_length("radcore"."counter_form_details"."name") <= 200),
	CONSTRAINT "ck_counter_form_details_phone" CHECK (char_length("radcore"."counter_form_details"."phone") <= 10),
	CONSTRAINT "ck_counter_form_details_email" CHECK (char_length("radcore"."counter_form_details"."email") <= 254),
	CONSTRAINT "ck_counter_form_details_city" CHECK (char_length("radcore"."counter_form_details"."city") <= 100),
	CONSTRAINT "ck_counter_form_details_pincode" CHECK (char_length("radcore"."counter_form_details"."pincode") <= 6)
);
--> statement-breakpoint
ALTER TABLE "radcore"."counter_form_details" ADD CONSTRAINT "counter_form_details_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "radcore"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- RAD-181 (ADR-011 §7): the form's contact details are personal data, so they are redacted: the audit trail shows that a row changed, never what it held.
SELECT radcore.audit_attach('counter_form_details', keep => array['reference'], redact => array['name', 'phone', 'email', 'city', 'pincode']);
