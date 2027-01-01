-- RAD-278 D-104: a month is locked and unlocked under books:lock alone. The owner gains the key (accounts and the admin
-- hold it), in the template too; every role holding it, custom ones too, now needs the second factor.
INSERT INTO radcore.role_grants (role, permission, scope) VALUES ('owner', 'books:lock', 'all')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope) VALUES ('owner', 'books:lock', 'all')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
UPDATE radcore.roles SET second_factor_required = true
WHERE NOT second_factor_required AND key IN (SELECT role FROM radcore.role_grants WHERE permission = 'books:lock');
