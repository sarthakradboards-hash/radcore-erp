CREATE TABLE "radcore"."assignment_turns" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"product_type_id" uuid PRIMARY KEY NOT NULL,
	"last_user_id" uuid
);
--> statement-breakpoint
CREATE TABLE "radcore"."technician_skills" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"user_id" uuid NOT NULL,
	"product_type_id" uuid NOT NULL,
	CONSTRAINT "pk_technician_skills" PRIMARY KEY("user_id","product_type_id")
);
--> statement-breakpoint
CREATE TABLE "radcore"."technicians" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"user_id" uuid PRIMARY KEY NOT NULL,
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
ALTER TABLE "radcore"."job_events" ADD COLUMN "outside_rules" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."jobs" ADD COLUMN "technician_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "radcore"."assignment_turns" ADD CONSTRAINT "assignment_turns_product_type_id_product_types_id_fk" FOREIGN KEY ("product_type_id") REFERENCES "radcore"."product_types"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."technician_skills" ADD CONSTRAINT "technician_skills_user_id_technicians_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "radcore"."technicians"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."technician_skills" ADD CONSTRAINT "technician_skills_product_type_id_product_types_id_fk" FOREIGN KEY ("product_type_id") REFERENCES "radcore"."product_types"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."technicians" ADD CONSTRAINT "technicians_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "radcore"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_technician_skills_product_type" ON "radcore"."technician_skills" USING btree ("product_type_id");--> statement-breakpoint
-- RAD-182 (ADR-011 §5, §9, §11): technicians, their product types and each type's round robin, audited (ADR-005 §5).
-- A technician's types are rewritten whole, and the technician removed only with no open job (lib-service checks).
SELECT radcore.audit_attach('technicians', keep => array['active']);
--> statement-breakpoint
SELECT radcore.audit_attach('technician_skills', keep => array['user_id'], owner => 'user_id', owner_table => 'technicians');
--> statement-breakpoint
SELECT radcore.audit_attach('assignment_turns', keep => array['last_user_id']);
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON radcore.assignment_turns FROM radcore_app;
--> statement-breakpoint
REVOKE TRUNCATE ON radcore.technicians, radcore.technician_skills FROM radcore_app;
--> statement-breakpoint
-- The alarm's "Got it" and a reassignment outside the rules are kept in the audit trail with the rest of the row.
SELECT radcore.audit_attach('jobs', keep => array['number', 'status', 'party_id', 'item_id', 'model_text', 'product_type_id', 'serial_no', 'unit_id', 'colour', 'issue', 'note',
  'items_left', 'warranty', 'sold_on', 'warranty_reason', 'technician_id', 'technician_seen_at']);
--> statement-breakpoint
SELECT radcore.audit_attach('job_events', keep => array['job_id', 'from_status', 'to_status', 'reason', 'technician_id', 'outside_rules']);
