-- D-109 (RAD-278, Sarthak 1 Jan): HR sees salaries and prepares payroll. It proposes pay changes and never approves them:
-- that moved to payroll:approve, which Admin and Owner hold.
INSERT INTO radcore.role_grants (role, permission, scope) SELECT 'hr', k, 'all' FROM unnest(array['pay:read', 'pay:write']) AS k ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope) SELECT 'hr', k, 'all' FROM unnest(array['pay:read', 'pay:write']) AS k ON CONFLICT DO NOTHING;
