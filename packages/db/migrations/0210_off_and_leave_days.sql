CREATE TABLE "radcore"."employee_leave_days" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"type_id" uuid NOT NULL,
	"days" integer,
	CONSTRAINT "ck_employee_leave_days_days" CHECK ("radcore"."employee_leave_days"."days" between 0 and 366)
);
--> statement-breakpoint
CREATE TABLE "radcore"."employee_weekly_offs" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"from_day" date NOT NULL,
	"weekday" text,
	CONSTRAINT "ck_employee_weekly_offs_weekday" CHECK ("radcore"."employee_weekly_offs"."weekday" in ('sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'company'))
);
--> statement-breakpoint
ALTER TABLE "radcore"."employee_leave_days" ADD CONSTRAINT "employee_leave_days_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "radcore"."employees"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."employee_leave_days" ADD CONSTRAINT "employee_leave_days_type_id_leave_types_id_fk" FOREIGN KEY ("type_id") REFERENCES "radcore"."leave_types"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."employee_weekly_offs" ADD CONSTRAINT "employee_weekly_offs_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "radcore"."employees"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_employee_leave_days_type" ON "radcore"."employee_leave_days" USING btree ("employee_id","type_id");--> statement-breakpoint
CREATE INDEX "ix_employee_leave_days_type" ON "radcore"."employee_leave_days" USING btree ("type_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_employee_weekly_offs_day" ON "radcore"."employee_weekly_offs" USING btree ("employee_id","from_day");
--> statement-breakpoint
-- D-090 (RAD-278): a person's own weekly off and leave days a year; audited, changed but never deleted (D-12).
SELECT radcore.audit_attach('employee_weekly_offs', keep => array['employee_id', 'from_day', 'weekday']);
--> statement-breakpoint
SELECT radcore.audit_attach('employee_leave_days', keep => array['employee_id', 'type_id', 'days']);
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON radcore.employee_weekly_offs, radcore.employee_leave_days FROM radcore_app;
