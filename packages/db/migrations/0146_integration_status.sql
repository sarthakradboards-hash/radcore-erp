CREATE TABLE "radcore"."integration_checks" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"source" text PRIMARY KEY NOT NULL,
	"checked_at" timestamp with time zone NOT NULL,
	"ok_at" timestamp with time zone,
	"error_code" text,
	"expires_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "radcore"."role_grants" DROP CONSTRAINT "ck_role_grants_scope";--> statement-breakpoint
ALTER TABLE "radcore"."role_templates" DROP CONSTRAINT "ck_role_templates_scope";--> statement-breakpoint
ALTER TABLE "radcore"."webhook_deliveries" ADD COLUMN "outcome" text;--> statement-breakpoint
ALTER TABLE "radcore"."webhook_deliveries" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "radcore"."role_grants" ADD CONSTRAINT "ck_role_grants_scope" CHECK ("radcore"."role_grants"."scope" in ('all', 'own') and ("radcore"."role_grants"."permission" not in ('parties:contact', 'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'money_accounts:read', 'sales:counter_credit', 'receipts:print', 'payments:read', 'books:lock', 'books:unlock', 'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'migration:approve', 'tds:read', 'gst:returns', 'gst:file', 'tasks:allocate', 'integrations:read', 'integrations:retry', 'integrations:manage') or "radcore"."role_grants"."scope" = 'all'));--> statement-breakpoint
ALTER TABLE "radcore"."role_templates" ADD CONSTRAINT "ck_role_templates_scope" CHECK ("radcore"."role_templates"."scope" in ('all', 'own') and ("radcore"."role_templates"."permission" not in ('parties:contact', 'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'money_accounts:read', 'sales:counter_credit', 'receipts:print', 'payments:read', 'books:lock', 'books:unlock', 'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'migration:approve', 'tds:read', 'gst:returns', 'gst:file', 'tasks:allocate', 'integrations:read', 'integrations:retry', 'integrations:manage') or "radcore"."role_templates"."scope" = 'all'));--> statement-breakpoint
ALTER TABLE "radcore"."webhook_deliveries" ADD CONSTRAINT "ck_webhook_deliveries_note" CHECK (char_length("radcore"."webhook_deliveries"."note") <= 500);--> statement-breakpoint
ALTER TABLE "radcore"."webhook_deliveries" ADD CONSTRAINT "ck_webhook_deliveries_outcome" CHECK ("radcore"."webhook_deliveries"."outcome" in ('done', 'held', 'stale', 'refused'));
--> statement-breakpoint
-- RAD-196 (ADR-013 §7, §11): audited like every table; it holds only when a token ends, never a secret.
SELECT radcore.audit_attach('integration_checks', keep => array['checked_at', 'ok_at', 'error_code', 'expires_at']);
--> statement-breakpoint
-- The status screen and its retry (ADR-013 §11): all-only keys, held by the admin and the owner, in each role's template
-- too (RAD-83). `integrations:manage` is for the later slices' screens (item map, templates, checks).
SELECT set_config('app.principal', 'system:migrate', true);
--> statement-breakpoint
INSERT INTO radcore.role_grants (role, permission, scope)
SELECT g.role, k.key, 'all' FROM (VALUES ('admin'), ('owner')) AS g(role),
  (VALUES ('integrations:read'), ('integrations:retry'), ('integrations:manage')) AS k(key)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope)
SELECT g.role, k.key, 'all' FROM (VALUES ('admin'), ('owner')) AS g(role),
  (VALUES ('integrations:read'), ('integrations:retry'), ('integrations:manage')) AS k(key)
ON CONFLICT DO NOTHING;
