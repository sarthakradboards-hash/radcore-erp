-- The owner may add customers too (RAD-266, Sarthak); an admin ticks parties:write for any other role.
INSERT INTO radcore.role_grants (role, permission, scope) VALUES ('owner', 'parties:write', 'all')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope) VALUES ('owner', 'parties:write', 'all')
ON CONFLICT DO NOTHING;
