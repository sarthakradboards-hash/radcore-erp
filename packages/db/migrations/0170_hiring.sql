CREATE TABLE "radcore"."applicants" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"opening_id" uuid NOT NULL,
	"name" text NOT NULL,
	"phone" text,
	"email" text,
	"stage" text DEFAULT 'applied' NOT NULL,
	"notes" text,
	"employee_id" uuid,
	CONSTRAINT "ck_applicants_name" CHECK (char_length("radcore"."applicants"."name") <= 120),
	CONSTRAINT "ck_applicants_phone" CHECK (char_length("radcore"."applicants"."phone") <= 16),
	CONSTRAINT "ck_applicants_email" CHECK (char_length("radcore"."applicants"."email") <= 254),
	CONSTRAINT "ck_applicants_notes" CHECK (char_length("radcore"."applicants"."notes") <= 1000),
	CONSTRAINT "ck_applicants_stage" CHECK ("radcore"."applicants"."stage" in ('applied', 'interview', 'offer', 'hired', 'rejected')),
	CONSTRAINT "ck_applicants_hired" CHECK (("radcore"."applicants"."stage" = 'hired') = ("radcore"."applicants"."employee_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "radcore"."openings" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"open" boolean DEFAULT true NOT NULL,
	CONSTRAINT "ck_openings_title" CHECK (char_length("radcore"."openings"."title") <= 80)
);
--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD COLUMN "department" text;--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD COLUMN "manager_id" uuid;--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD COLUMN "work_state" char(2);--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD COLUMN "user_id" uuid;--> statement-breakpoint
ALTER TABLE "radcore"."applicants" ADD CONSTRAINT "applicants_opening_id_openings_id_fk" FOREIGN KEY ("opening_id") REFERENCES "radcore"."openings"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."applicants" ADD CONSTRAINT "applicants_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "radcore"."employees"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_applicants_opening" ON "radcore"."applicants" USING btree ("opening_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_applicants_employee" ON "radcore"."applicants" USING btree ("employee_id");--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD CONSTRAINT "employees_manager_id_employees_id_fk" FOREIGN KEY ("manager_id") REFERENCES "radcore"."employees"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD CONSTRAINT "employees_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "radcore"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_employees_user" ON "radcore"."employees" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "ix_employees_manager" ON "radcore"."employees" USING btree ("manager_id");--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD CONSTRAINT "ck_employees_department" CHECK (char_length("radcore"."employees"."department") <= 80);--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD CONSTRAINT "ck_employees_manager" CHECK ("radcore"."employees"."manager_id" <> "radcore"."employees"."id");--> statement-breakpoint
ALTER TABLE "radcore"."employees" ADD CONSTRAINT "ck_employees_work_state" CHECK ("radcore"."employees"."work_state" ~ '^[0-9]{2}$');
--> statement-breakpoint
-- RAD-212 (ADR-014 §2): hiring is audited like the employee master, phone and email redacted (RAD-40); kept, never deleted (D-12).
SELECT radcore.audit_attach('employees', keep => array['code', 'name', 'designation', 'joined_on', 'active', 'code_key', 'department', 'manager_id',
  'work_state', 'user_id'], redact => array['phone', 'email']);
--> statement-breakpoint
SELECT radcore.audit_attach('openings', keep => array['title', 'open']);
--> statement-breakpoint
SELECT radcore.audit_attach('applicants', keep => array['opening_id', 'name', 'stage', 'employee_id'], redact => array['phone', 'email', 'notes']);
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON radcore.openings, radcore.applicants FROM radcore_app;
--> statement-breakpoint
-- The architect on RAD-212: employees:read starts with admin, owner and HR only; others are granted it on the role screen.
DELETE FROM radcore.role_grants WHERE permission = 'employees:read' AND role IN ('accounts', 'operations', 'service_head');
--> statement-breakpoint
DELETE FROM radcore.role_templates WHERE permission = 'employees:read' AND role IN ('accounts', 'operations', 'service_head');
