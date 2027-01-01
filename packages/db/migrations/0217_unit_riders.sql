CREATE TABLE "radcore"."unit_riders" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"unit_id" uuid NOT NULL,
	"sale_line_id" uuid NOT NULL,
	"name" text NOT NULL,
	"phone" text NOT NULL,
	"bought_on" date NOT NULL,
	CONSTRAINT "ck_unit_riders_name" CHECK (char_length("radcore"."unit_riders"."name") <= 200)
);
--> statement-breakpoint
ALTER TABLE "radcore"."role_grants" DROP CONSTRAINT "ck_role_grants_scope";--> statement-breakpoint
ALTER TABLE "radcore"."role_templates" DROP CONSTRAINT "ck_role_templates_scope";--> statement-breakpoint
ALTER TABLE "radcore"."unit_riders" ADD CONSTRAINT "unit_riders_unit_id_units_id_fk" FOREIGN KEY ("unit_id") REFERENCES "radcore"."units"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."unit_riders" ADD CONSTRAINT "unit_riders_sale_line_id_delivery_lines_id_fk" FOREIGN KEY ("sale_line_id") REFERENCES "radcore"."delivery_lines"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_unit_riders_sale" ON "radcore"."unit_riders" USING btree ("unit_id","sale_line_id");--> statement-breakpoint
CREATE INDEX "ix_unit_riders_sale_line" ON "radcore"."unit_riders" USING btree ("sale_line_id");--> statement-breakpoint
ALTER TABLE "radcore"."role_grants" ADD CONSTRAINT "ck_role_grants_scope" CHECK ("radcore"."role_grants"."scope" in ('all', 'own') and ("radcore"."role_grants"."permission" not in ('parties:contact', 'suppliers:contact', 'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'money_accounts:read', 'sales:counter_credit', 'receipts:print', 'payments:read', 'books:lock', 'books:unlock', 'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'migration:approve', 'tds:read', 'gst:returns', 'gst:file', 'tasks:allocate', 'integrations:manage', 'online_orders:review', 'integrations:read', 'integrations:retry', 'jobs:reports', 'warranty_claims:write', 'units:register', 'attendance:read', 'attendance:write', 'leave:approve', 'invoices:extend_due') or "radcore"."role_grants"."scope" = 'all'));--> statement-breakpoint
ALTER TABLE "radcore"."role_templates" ADD CONSTRAINT "ck_role_templates_scope" CHECK ("radcore"."role_templates"."scope" in ('all', 'own') and ("radcore"."role_templates"."permission" not in ('parties:contact', 'suppliers:contact', 'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'money_accounts:read', 'sales:counter_credit', 'receipts:print', 'payments:read', 'books:lock', 'books:unlock', 'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'migration:approve', 'tds:read', 'gst:returns', 'gst:file', 'tasks:allocate', 'integrations:manage', 'online_orders:review', 'integrations:read', 'integrations:retry', 'jobs:reports', 'warranty_claims:write', 'units:register', 'attendance:read', 'attendance:write', 'leave:approve', 'invoices:extend_due') or "radcore"."role_templates"."scope" = 'all'));
--> statement-breakpoint
-- D-054 (RAD-278): who rode a franchise's vehicle away; audited (name and phone redacted), corrected but never deleted (D-12).
SELECT radcore.audit_attach('unit_riders', keep => array['unit_id', 'sale_line_id', 'bought_on'], redact => array['name', 'phone']);
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON radcore.unit_riders FROM radcore_app;
--> statement-breakpoint
-- units:register: admin, sales, counter and the service manager to begin with; an admin ticks it for any other role.
INSERT INTO radcore.role_grants (role, permission, scope)
SELECT r, 'units:register', 'all' FROM unnest(array['admin', 'sales', 'counter', 'service_head']) AS r
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope)
SELECT r, 'units:register', 'all' FROM unnest(array['admin', 'sales', 'counter', 'service_head']) AS r
ON CONFLICT DO NOTHING;
