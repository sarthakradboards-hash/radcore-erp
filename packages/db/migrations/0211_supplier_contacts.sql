ALTER TABLE "radcore"."role_grants" DROP CONSTRAINT "ck_role_grants_scope";--> statement-breakpoint
ALTER TABLE "radcore"."role_templates" DROP CONSTRAINT "ck_role_templates_scope";--> statement-breakpoint
ALTER TABLE "radcore"."role_grants" ADD CONSTRAINT "ck_role_grants_scope" CHECK ("radcore"."role_grants"."scope" in ('all', 'own') and ("radcore"."role_grants"."permission" not in ('parties:contact', 'suppliers:contact', 'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'money_accounts:read', 'sales:counter_credit', 'receipts:print', 'payments:read', 'books:lock', 'books:unlock', 'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'migration:approve', 'tds:read', 'gst:returns', 'gst:file', 'tasks:allocate', 'integrations:manage', 'online_orders:review', 'integrations:read', 'integrations:retry', 'jobs:reports', 'warranty_claims:write', 'attendance:read', 'attendance:write', 'leave:approve', 'invoices:extend_due') or "radcore"."role_grants"."scope" = 'all'));--> statement-breakpoint
ALTER TABLE "radcore"."role_templates" ADD CONSTRAINT "ck_role_templates_scope" CHECK ("radcore"."role_templates"."scope" in ('all', 'own') and ("radcore"."role_templates"."permission" not in ('parties:contact', 'suppliers:contact', 'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'money_accounts:read', 'sales:counter_credit', 'receipts:print', 'payments:read', 'books:lock', 'books:unlock', 'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'migration:approve', 'tds:read', 'gst:returns', 'gst:file', 'tasks:allocate', 'integrations:manage', 'online_orders:review', 'integrations:read', 'integrations:retry', 'jobs:reports', 'warranty_claims:write', 'attendance:read', 'attendance:write', 'leave:approve', 'invoices:extend_due') or "radcore"."role_templates"."scope" = 'all'));--> statement-breakpoint
-- RAD-278 D-110: suppliers' contact details have a key of their own. It goes to Accounts, and to every role holding
-- parties:contact (custom ones too), so nobody loses what they see today; in the templates too, so a reset keeps it.
INSERT INTO radcore.role_grants (role, permission, scope)
SELECT role, 'suppliers:contact', 'all' FROM radcore.role_grants WHERE permission = 'parties:contact'
UNION SELECT 'accounts', 'suppliers:contact', 'all'
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope)
SELECT role, 'suppliers:contact', 'all' FROM radcore.role_templates WHERE permission = 'parties:contact'
UNION SELECT 'accounts', 'suppliers:contact', 'all'
ON CONFLICT DO NOTHING;
