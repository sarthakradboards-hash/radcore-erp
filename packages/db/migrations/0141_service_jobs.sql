CREATE TABLE "radcore"."job_events" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"from_status" text,
	"to_status" text NOT NULL,
	"reason" text,
	"technician_id" text,
	CONSTRAINT "ck_job_events_reason" CHECK (char_length("radcore"."job_events"."reason") <= 500)
);
--> statement-breakpoint
CREATE TABLE "radcore"."job_photos" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"file_id" uuid PRIMARY KEY NOT NULL,
	"job_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	CONSTRAINT "ck_job_photos_position" CHECK ("radcore"."job_photos"."position" between 0 and 2)
);
--> statement-breakpoint
CREATE TABLE "radcore"."job_signatures" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"job_id" uuid NOT NULL,
	"signer" text NOT NULL,
	"file_id" uuid NOT NULL,
	CONSTRAINT "pk_job_signatures" PRIMARY KEY("job_id","signer"),
	CONSTRAINT "job_signatures_fileId_unique" UNIQUE("file_id"),
	CONSTRAINT "ck_job_signatures_signer" CHECK ("radcore"."job_signatures"."signer" in ('customer', 'receiver'))
);
--> statement-breakpoint
CREATE TABLE "radcore"."jobs" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text,
	"status" text NOT NULL,
	"party_id" uuid,
	"item_id" uuid,
	"model_text" text,
	"product_type_id" uuid,
	"serial_no" text,
	"unit_id" uuid,
	"colour" text,
	"issue" text NOT NULL,
	"note" text,
	"items_left" text[] DEFAULT '{}'::text[] NOT NULL,
	"warranty" text NOT NULL,
	"sold_on" date,
	"warranty_reason" text,
	"technician_id" text,
	CONSTRAINT "jobs_number_unique" UNIQUE("number"),
	CONSTRAINT "ck_jobs_model_text" CHECK (char_length("radcore"."jobs"."model_text") <= 120),
	CONSTRAINT "ck_jobs_serial_no" CHECK (char_length("radcore"."jobs"."serial_no") <= 60),
	CONSTRAINT "ck_jobs_colour" CHECK (char_length("radcore"."jobs"."colour") <= 40),
	CONSTRAINT "ck_jobs_issue" CHECK (char_length("radcore"."jobs"."issue") <= 1000),
	CONSTRAINT "ck_jobs_note" CHECK (char_length("radcore"."jobs"."note") <= 1000),
	CONSTRAINT "ck_jobs_warranty_reason" CHECK (char_length("radcore"."jobs"."warranty_reason") <= 500),
	CONSTRAINT "ck_jobs_status" CHECK ("radcore"."jobs"."status" in ('at_counter', 'diagnosis', 'quote', 'approval', 'repair', 'parts', 'ready', 'handed_back',
    'returned', 'cancelled')),
	CONSTRAINT "ck_jobs_received" CHECK ("radcore"."jobs"."status" = 'at_counter' or "radcore"."jobs"."party_id" is not null),
	CONSTRAINT "ck_jobs_model" CHECK ("radcore"."jobs"."item_id" is not null or "radcore"."jobs"."model_text" is not null),
	CONSTRAINT "ck_jobs_product_type" CHECK ("radcore"."jobs"."status" = 'at_counter' or "radcore"."jobs"."product_type_id" is not null),
	CONSTRAINT "ck_jobs_warranty" CHECK ("radcore"."jobs"."warranty" in ('warranty', 'out_of_warranty', 'non_warranty')),
	CONSTRAINT "ck_jobs_items_left" CHECK ("radcore"."jobs"."items_left" <@ array['bag', 'box', 'remote', 'charger', 'other']::text[])
);
--> statement-breakpoint
ALTER TABLE "radcore"."files" DROP CONSTRAINT "ck_files_kind";--> statement-breakpoint
ALTER TABLE "radcore"."job_events" ADD CONSTRAINT "job_events_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "radcore"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."job_photos" ADD CONSTRAINT "job_photos_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "radcore"."files"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."job_photos" ADD CONSTRAINT "job_photos_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "radcore"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."job_signatures" ADD CONSTRAINT "job_signatures_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "radcore"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."job_signatures" ADD CONSTRAINT "job_signatures_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "radcore"."files"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."jobs" ADD CONSTRAINT "jobs_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "radcore"."parties"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."jobs" ADD CONSTRAINT "jobs_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "radcore"."items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."jobs" ADD CONSTRAINT "jobs_product_type_id_product_types_id_fk" FOREIGN KEY ("product_type_id") REFERENCES "radcore"."product_types"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."jobs" ADD CONSTRAINT "jobs_unit_id_units_id_fk" FOREIGN KEY ("unit_id") REFERENCES "radcore"."units"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_job_events_job" ON "radcore"."job_events" USING btree ("job_id","created_at");--> statement-breakpoint
CREATE INDEX "ix_job_events_technician" ON "radcore"."job_events" USING btree ("technician_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_job_photos_job_position" ON "radcore"."job_photos" USING btree ("job_id","position");--> statement-breakpoint
CREATE INDEX "ix_jobs_status" ON "radcore"."jobs" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "ix_jobs_party" ON "radcore"."jobs" USING btree ("party_id");--> statement-breakpoint
CREATE INDEX "ix_jobs_item" ON "radcore"."jobs" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "ix_jobs_product_type" ON "radcore"."jobs" USING btree ("product_type_id");--> statement-breakpoint
CREATE INDEX "ix_jobs_unit" ON "radcore"."jobs" USING btree ("unit_id");--> statement-breakpoint
CREATE INDEX "ix_jobs_technician" ON "radcore"."jobs" USING btree ("technician_id");--> statement-breakpoint
ALTER TABLE "radcore"."files" ADD CONSTRAINT "ck_files_kind" CHECK ("radcore"."files"."kind" in ('photo', 'resume', 'statement', 'import', 'item_picture', 'delivery_photo', 'delivery_note', 'purchase_bill', 'expense_bill', 'job_photo', 'job_signature'));--> statement-breakpoint
CREATE VIEW "radcore"."v_unit_sales" AS (select u.id as unit_id, u.item_id, u.serial_key, i.party_id, min(i.business_date) as sold_on
  from radcore.units u
  join radcore.invoice_lines l on l.delivery_line_id = u.sale_line_id
  join radcore.invoices i on i.id = l.invoice_id and i.status = 'posted'
  group by u.id, u.item_id, u.serial_key, i.party_id);--> statement-breakpoint
-- RAD-24's rule for a view's migration: no writing through a view, since a simple view writes as its owner.
REVOKE INSERT, UPDATE, DELETE ON "radcore"."v_unit_sales" FROM radcore_app;
--> statement-breakpoint
-- RAD-180 (ADR-011 §2, §11): the workshop's records, audited (ADR-005 §5, §7c). A job's history is append-only: a row is
-- written once and never changed or removed but with its job, by the foreign key (a counter form discarded, W2).
SELECT radcore.audit_attach('jobs', keep => array['number', 'status', 'party_id', 'item_id', 'model_text', 'product_type_id', 'serial_no', 'unit_id', 'colour', 'issue', 'note',
  'items_left', 'warranty', 'sold_on', 'warranty_reason', 'technician_id']);
--> statement-breakpoint
SELECT radcore.audit_attach('job_events', keep => array['job_id', 'from_status', 'to_status', 'reason', 'technician_id']);
--> statement-breakpoint
SELECT radcore.audit_attach('job_photos', keep => array['job_id', 'position']);
--> statement-breakpoint
SELECT radcore.audit_attach('job_signatures', keep => array['file_id']);
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON radcore.job_events FROM radcore_app;
--> statement-breakpoint
-- The keys of ADR-011 §5 and their default roles. A technician sees and works only the jobs assigned to them (`own`, E7).
-- In each role's template too (RAD-83). The admin holds every key. jobs:setup is RAD-190's (0139).
INSERT INTO radcore.role_grants (role, permission, scope)
SELECT g.role, g.permission, g.scope FROM (VALUES
  ('admin', 'jobs:read', 'all'), ('owner', 'jobs:read', 'all'), ('service_head', 'jobs:read', 'all'), ('counter', 'jobs:read', 'all'),
  ('technician', 'jobs:read', 'own'),
  ('admin', 'jobs:intake', 'all'), ('counter', 'jobs:intake', 'all'), ('service_head', 'jobs:intake', 'all'),
  ('admin', 'jobs:assign', 'all'), ('service_head', 'jobs:assign', 'all'),
  ('admin', 'jobs:work', 'all'), ('service_head', 'jobs:work', 'all'), ('technician', 'jobs:work', 'own'),
  ('admin', 'estimates:read', 'all'), ('owner', 'estimates:read', 'all'), ('service_head', 'estimates:read', 'all'), ('counter', 'estimates:read', 'all'),
  ('admin', 'estimates:write', 'all'), ('service_head', 'estimates:write', 'all'),
  ('admin', 'jobs:warranty', 'all'), ('service_head', 'jobs:warranty', 'all'),
  ('admin', 'jobs:share', 'all'), ('service_head', 'jobs:share', 'all'), ('counter', 'jobs:share', 'all'),
  ('admin', 'jobs:hand_back', 'all'), ('counter', 'jobs:hand_back', 'all'), ('service_head', 'jobs:hand_back', 'all'),
  ('admin', 'jobs:cancel', 'all'), ('service_head', 'jobs:cancel', 'all'),
  ('admin', 'jobs:reports', 'all'), ('owner', 'jobs:reports', 'all'), ('service_head', 'jobs:reports', 'all'),
  ('admin', 'warranty_claims:write', 'all'), ('service_head', 'warranty_claims:write', 'all'), ('accounts', 'warranty_claims:write', 'all')
) AS g(role, permission, scope)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope)
SELECT role, permission, scope FROM radcore.role_grants
WHERE permission IN ('jobs:read', 'jobs:intake', 'jobs:assign', 'jobs:work', 'estimates:read', 'estimates:write', 'jobs:warranty', 'jobs:share',
  'jobs:hand_back', 'jobs:cancel', 'jobs:reports', 'warranty_claims:write')
ON CONFLICT DO NOTHING;
