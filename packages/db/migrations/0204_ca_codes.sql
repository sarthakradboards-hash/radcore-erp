-- RAD-277: our own codes (CA-06, CA-18) come out of the seeded texts people see. Only a text still exactly as seeded is
-- changed, so nothing a person edited is; each change is in the audit trail, with the old text.
UPDATE radcore.rcm_rules SET note = replace(note, ' (CA-06)', '') WHERE note IN (
  'Goods transport agency services (CA-06)',
  'Legal services by an advocate or a firm of advocates (CA-06)',
  'Sponsorship services (CA-06)',
  'Security services by a supplier other than a body corporate (CA-06)');
--> statement-breakpoint
UPDATE radcore.tds_rates SET source = 'Finance Act 2025; Income-tax Act 2025 s.393'
  WHERE source = 'Finance Act 2025; Income-tax Act 2025 s.393 (CA-18)';
--> statement-breakpoint
UPDATE radcore.tds_rates SET note = 'Rent over 50,000 a month, billed by the month'
    || CASE WHEN confirmed THEN '' ELSE ' (to be confirmed by your CA)' END
  WHERE note = 'Rent over 50,000 a month, billed by the month (CA-18 confirms)';
