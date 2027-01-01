-- The decided role rules (RAD-278: D-011, D-111, D-113). Sales delivers and bills what it sells; the service manager reads
-- customers' contacts; only Accounts, the Owner and Admins raise purchase orders, so stores needs no cost prices.
INSERT INTO radcore.role_grants (role, permission, scope) VALUES
  ('sales', 'invoices:write', 'all'), ('sales', 'deliveries:write', 'all'), ('service_head', 'parties:contact', 'all'),
  ('owner', 'purchasing:write', 'all'), ('accounts', 'purchasing:write', 'all')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope) VALUES
  ('sales', 'invoices:write', 'all'), ('sales', 'deliveries:write', 'all'), ('service_head', 'parties:contact', 'all'),
  ('owner', 'purchasing:write', 'all'), ('accounts', 'purchasing:write', 'all')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
DELETE FROM radcore.role_grants WHERE role = 'stores' AND permission IN ('cost:read', 'purchasing:write');
--> statement-breakpoint
DELETE FROM radcore.role_templates WHERE role = 'stores' AND permission IN ('cost:read', 'purchasing:write');
--> statement-breakpoint
-- The Roles page says what stores does; a description an owner has reworded stays.
UPDATE radcore.roles SET description = 'Whoever receives and issues goods: inward and QC, transfers, counts and adjustments, imports'
WHERE key = 'stores' AND description = 'Whoever receives and issues goods: purchase orders, inward and QC, transfers, counts and adjustments, imports';
