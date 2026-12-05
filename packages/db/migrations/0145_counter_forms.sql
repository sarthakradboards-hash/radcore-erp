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
-- RAD-181 (ADR-011 §7): the form's contact details are left out of the audit, so a discarded form leaves nothing of them in audit_log.
SELECT radcore.audit_attach('counter_form_details', capture => false);
--> statement-breakpoint
DROP VIEW "radcore"."v_schema_missing_triggers";--> statement-breakpoint
CREATE VIEW "radcore"."v_schema_missing_triggers" AS (select n.nspname::text as schema_name, c.relname::text as table_name, t.name::text as missing
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  cross join (values ('stamp_who_when'), ('audit_row')) as t(name)
  where c.relkind in ('r', 'p') and not c.relispartition
    and n.nspname not in ('pg_catalog', 'information_schema', 'pgboss', 'drizzle', 'radcore_ext', 'ratelimit')
    and left(n.nspname, 3) <> 'pg_'
    and not (t.name = 'audit_row' and n.nspname = 'radcore'
      and c.relname in ('audit_log', 'access_log', 'event_log', 'saved_once', 'jobs_outbox', 'webhook_deliveries', 'sessions',
        'change_reasons', 'user_sign_ins', 'number_counters', 'pending_document_checks', 'stock_positions', 'notifications',
        'counter_form_details'))
    and not exists (select 1 from pg_catalog.pg_trigger g
      where g.tgrelid = c.oid and g.tgname = t.name and not g.tgisinternal));
-- RAD-24's rule for a view's migration: no writing through a view, since a simple view writes as its owner.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON "radcore"."v_schema_missing_triggers" FROM radcore_app;
