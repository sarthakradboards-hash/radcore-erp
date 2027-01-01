-- The sales dashboard has a key of its own (RAD-278: D-112): every role that reads sales now keeps it, custom ones too,
-- except Counter, which keeps its invoice list.
INSERT INTO radcore.role_grants (role, permission, scope)
SELECT DISTINCT role, 'sales:dashboard', 'all' FROM radcore.role_grants WHERE permission = 'sales:read' AND role <> 'counter'
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope)
SELECT DISTINCT role, 'sales:dashboard', 'all' FROM radcore.role_templates WHERE permission = 'sales:read' AND role <> 'counter'
ON CONFLICT DO NOTHING;
