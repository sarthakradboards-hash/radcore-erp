CREATE TABLE "radcore"."warranty_claim_lines" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_id" uuid NOT NULL,
	"job_part_id" uuid NOT NULL,
	"count" smallint NOT NULL,
	CONSTRAINT "ck_warranty_claim_lines_quantity" CHECK ("radcore"."warranty_claim_lines"."count" between 1 and 99)
);
--> statement-breakpoint
CREATE TABLE "radcore"."warranty_claims" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"supplier_id" uuid NOT NULL,
	"claimed_on" date NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"notes" text,
	"credit_id" uuid,
	CONSTRAINT "ck_warranty_claims_notes" CHECK (char_length("radcore"."warranty_claims"."notes") <= 500),
	CONSTRAINT "ck_warranty_claims_status" CHECK ("radcore"."warranty_claims"."status" in ('open', 'credited', 'cancelled')),
	CONSTRAINT "ck_warranty_claims_credit" CHECK (("radcore"."warranty_claims"."status" = 'credited') = ("radcore"."warranty_claims"."credit_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "radcore"."warranty_claim_lines" ADD CONSTRAINT "warranty_claim_lines_claim_id_warranty_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "radcore"."warranty_claims"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."warranty_claim_lines" ADD CONSTRAINT "warranty_claim_lines_job_part_id_job_parts_id_fk" FOREIGN KEY ("job_part_id") REFERENCES "radcore"."job_parts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."warranty_claims" ADD CONSTRAINT "warranty_claims_supplier_id_parties_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "radcore"."parties"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."warranty_claims" ADD CONSTRAINT "warranty_claims_credit_id_supplier_credits_id_fk" FOREIGN KEY ("credit_id") REFERENCES "radcore"."supplier_credits"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_warranty_claim_lines_part" ON "radcore"."warranty_claim_lines" USING btree ("claim_id","job_part_id");--> statement-breakpoint
CREATE INDEX "ix_warranty_claim_lines_part" ON "radcore"."warranty_claim_lines" USING btree ("job_part_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_warranty_claims_credit" ON "radcore"."warranty_claims" USING btree ("credit_id");--> statement-breakpoint
CREATE INDEX "ix_warranty_claims_supplier" ON "radcore"."warranty_claims" USING btree ("supplier_id");--> statement-breakpoint
CREATE INDEX "ix_warranty_claims_date" ON "radcore"."warranty_claims" USING btree ("claimed_on","created_at","id");--> statement-breakpoint
-- RAD-191 (W12; ADR-011 §10): claims are audited in full; their lines are their parts (ADR-001 §8b).
SELECT radcore.audit_attach('warranty_claims', keep => array['supplier_id', 'claimed_on', 'status', 'notes', 'credit_id']);
--> statement-breakpoint
SELECT radcore.audit_attach('warranty_claim_lines', keep => array['claim_id', 'job_part_id', 'count'], owner => 'claim_id', owner_table => 'warranty_claims');
--> statement-breakpoint
REVOKE TRUNCATE ON radcore.warranty_claims, radcore.warranty_claim_lines FROM radcore_app;--> statement-breakpoint
-- warranty_claims:write is all-only (the architect on RAD-191): claims have no owner.
ALTER TABLE "radcore"."role_grants" DROP CONSTRAINT "ck_role_grants_scope";--> statement-breakpoint
ALTER TABLE "radcore"."role_templates" DROP CONSTRAINT "ck_role_templates_scope";--> statement-breakpoint
ALTER TABLE "radcore"."role_grants" ADD CONSTRAINT "ck_role_grants_scope" CHECK ("radcore"."role_grants"."scope" in ('all', 'own') and ("radcore"."role_grants"."permission" not in ('parties:contact', 'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'money_accounts:read', 'sales:counter_credit', 'receipts:print', 'payments:read', 'books:lock', 'books:unlock', 'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'migration:approve', 'tds:read', 'gst:returns', 'gst:file', 'tasks:allocate', 'integrations:manage', 'online_orders:review', 'integrations:read', 'integrations:retry', 'jobs:reports', 'warranty_claims:write') or "radcore"."role_grants"."scope" = 'all'));--> statement-breakpoint
ALTER TABLE "radcore"."role_templates" ADD CONSTRAINT "ck_role_templates_scope" CHECK ("radcore"."role_templates"."scope" in ('all', 'own') and ("radcore"."role_templates"."permission" not in ('parties:contact', 'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'money_accounts:read', 'sales:counter_credit', 'receipts:print', 'payments:read', 'books:lock', 'books:unlock', 'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'migration:approve', 'tds:read', 'gst:returns', 'gst:file', 'tasks:allocate', 'integrations:manage', 'online_orders:review', 'integrations:read', 'integrations:retry', 'jobs:reports', 'warranty_claims:write') or "radcore"."role_templates"."scope" = 'all'));