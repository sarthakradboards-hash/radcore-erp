ALTER TABLE "radcore"."role_grants" DROP CONSTRAINT "ck_role_grants_scope";--> statement-breakpoint
ALTER TABLE "radcore"."role_templates" DROP CONSTRAINT "ck_role_templates_scope";--> statement-breakpoint
ALTER TABLE "radcore"."role_grants" ADD CONSTRAINT "ck_role_grants_scope" CHECK ("radcore"."role_grants"."scope" in ('all', 'own') and ("radcore"."role_grants"."permission" not in ('parties:contact', 'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'money_accounts:read', 'sales:counter_credit', 'receipts:print', 'payments:read', 'books:lock', 'books:unlock', 'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'tds:read', 'gst:returns', 'gst:file') or "radcore"."role_grants"."scope" = 'all'));--> statement-breakpoint
ALTER TABLE "radcore"."role_templates" ADD CONSTRAINT "ck_role_templates_scope" CHECK ("radcore"."role_templates"."scope" in ('all', 'own') and ("radcore"."role_templates"."permission" not in ('parties:contact', 'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'money_accounts:read', 'sales:counter_credit', 'receipts:print', 'payments:read', 'books:lock', 'books:unlock', 'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'tds:read', 'gst:returns', 'gst:file') or "radcore"."role_templates"."scope" = 'all'));--> statement-breakpoint
-- migration:write (ADR-009 §9, §14): all-only (the import steps write the whole company's opening data), so the
-- role-scope CHECKs above list it. The admin and accounts run the Vyapar import steps, in each role's template too
-- (RAD-83). The admin holds every key.
INSERT INTO radcore.role_grants (role, permission, scope)
SELECT g.role, 'migration:write', 'all' FROM (VALUES ('admin'), ('accounts')) AS g(role)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope)
SELECT g.role, 'migration:write', 'all' FROM (VALUES ('admin'), ('accounts')) AS g(role)
ON CONFLICT DO NOTHING;
