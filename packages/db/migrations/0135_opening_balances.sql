CREATE TABLE "radcore"."opening_balance_lines" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"opening_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"qty" numeric(18, 3) NOT NULL,
	"value" numeric(18, 2) NOT NULL,
	"units" jsonb NOT NULL,
	CONSTRAINT "ck_opening_balance_lines_qty" CHECK ("radcore"."opening_balance_lines"."qty" > 0 and "radcore"."opening_balance_lines"."qty" <> 'NaN'),
	CONSTRAINT "ck_opening_balance_lines_value" CHECK ("radcore"."opening_balance_lines"."value" >= 0 and "radcore"."opening_balance_lines"."value" <> 'NaN'),
	CONSTRAINT "ck_opening_balance_lines_line_no" CHECK ("radcore"."opening_balance_lines"."line_no" > 0)
);
--> statement-breakpoint
CREATE TABLE "radcore"."opening_balances" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"number" text,
	"business_date" date NOT NULL,
	"posted_entry_id" uuid,
	"decided_at" timestamp with time zone,
	"decided_by" text,
	"reject_reason" text,
	CONSTRAINT "opening_balances_number_unique" UNIQUE("number"),
	CONSTRAINT "ck_opening_balances_reject_reason" CHECK (char_length("radcore"."opening_balances"."reject_reason") <= 500),
	CONSTRAINT "ck_opening_balances_kind" CHECK ("radcore"."opening_balances"."kind" in ('stock', 'balances')),
	CONSTRAINT "ck_opening_balances_status" CHECK ("radcore"."opening_balances"."status" in ('draft', 'posted', 'rejected')),
	CONSTRAINT "ck_opening_balances_posted" CHECK (("radcore"."opening_balances"."status" = 'posted') = ("radcore"."opening_balances"."number" is not null) and ("radcore"."opening_balances"."status" = 'posted' or "radcore"."opening_balances"."posted_entry_id" is null)),
	CONSTRAINT "ck_opening_balances_decided" CHECK (("radcore"."opening_balances"."status" = 'draft') = ("radcore"."opening_balances"."decided_at" is null) and ("radcore"."opening_balances"."status" = 'rejected') = ("radcore"."opening_balances"."reject_reason" is not null))
);
--> statement-breakpoint
ALTER TABLE "radcore"."role_grants" DROP CONSTRAINT "ck_role_grants_scope";--> statement-breakpoint
ALTER TABLE "radcore"."role_templates" DROP CONSTRAINT "ck_role_templates_scope";--> statement-breakpoint
ALTER TABLE "radcore"."opening_balance_lines" ADD CONSTRAINT "opening_balance_lines_opening_id_opening_balances_id_fk" FOREIGN KEY ("opening_id") REFERENCES "radcore"."opening_balances"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."opening_balance_lines" ADD CONSTRAINT "opening_balance_lines_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "radcore"."items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."opening_balance_lines" ADD CONSTRAINT "opening_balance_lines_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "radcore"."locations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."opening_balances" ADD CONSTRAINT "opening_balances_posted_entry_id_journal_entries_id_fk" FOREIGN KEY ("posted_entry_id") REFERENCES "radcore"."journal_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_opening_balance_lines_line" ON "radcore"."opening_balance_lines" USING btree ("opening_id","line_no");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_opening_balance_lines_place" ON "radcore"."opening_balance_lines" USING btree ("opening_id","item_id","location_id");--> statement-breakpoint
CREATE INDEX "ix_opening_balance_lines_item" ON "radcore"."opening_balance_lines" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "ix_opening_balance_lines_location" ON "radcore"."opening_balance_lines" USING btree ("location_id");--> statement-breakpoint
CREATE INDEX "ix_opening_balances_created" ON "radcore"."opening_balances" USING btree ("created_at","id");--> statement-breakpoint
CREATE INDEX "ix_opening_balances_kind" ON "radcore"."opening_balances" USING btree ("kind","status");--> statement-breakpoint
CREATE INDEX "ix_opening_balances_created_by" ON "radcore"."opening_balances" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "ix_opening_balances_posted_entry" ON "radcore"."opening_balances" USING btree ("posted_entry_id");--> statement-breakpoint
ALTER TABLE "radcore"."role_grants" ADD CONSTRAINT "ck_role_grants_scope" CHECK ("radcore"."role_grants"."scope" in ('all', 'own') and ("radcore"."role_grants"."permission" not in ('parties:contact', 'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'money_accounts:read', 'sales:counter_credit', 'receipts:print', 'payments:read', 'books:lock', 'books:unlock', 'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'migration:approve', 'tds:read', 'gst:returns', 'gst:file') or "radcore"."role_grants"."scope" = 'all'));--> statement-breakpoint
ALTER TABLE "radcore"."role_templates" ADD CONSTRAINT "ck_role_templates_scope" CHECK ("radcore"."role_templates"."scope" in ('all', 'own') and ("radcore"."role_templates"."permission" not in ('parties:contact', 'leads:contact', 'leads:unassigned', 'campaigns:read', 'campaigns:write', 'money_accounts:read', 'sales:counter_credit', 'receipts:print', 'payments:read', 'books:lock', 'books:unlock', 'bank:read', 'bank:reconcile', 'reports:read', 'migration:write', 'migration:approve', 'tds:read', 'gst:returns', 'gst:file') or "radcore"."role_templates"."scope" = 'all'));--> statement-breakpoint
-- RAD-162 (M5-16; ADR-009 §14): opening balances, a posted document (ADR-005 §7b) that only ever moves from draft, to
-- posted when a second person approves it, or to rejected. While a draft nothing but that move changes it; after, nothing.
INSERT INTO radcore.state_transitions (document_table, from_status, to_status) VALUES
  ('opening_balances', 'draft', 'posted'), ('opening_balances', 'draft', 'rejected');
--> statement-breakpoint
CREATE TRIGGER guard_posted_document BEFORE INSERT OR UPDATE OR DELETE ON radcore.opening_balances
  FOR EACH ROW EXECUTE FUNCTION radcore.guard_posted_document('draft', '', '');
--> statement-breakpoint
CREATE TRIGGER guard_document_line BEFORE INSERT OR UPDATE OR DELETE ON radcore.opening_balance_lines
  FOR EACH ROW EXECUTE FUNCTION radcore.guard_document_line('opening_balances', 'opening_id', 'draft');
--> statement-breakpoint
-- Audited in full; the lines are the document's parts (ADR-001 §8b). Serial and chassis numbers are no one's personal data.
SELECT radcore.audit_attach('opening_balances', keep => array['kind', 'status', 'number', 'business_date', 'posted_entry_id', 'decided_at',
  'decided_by', 'reject_reason']);
--> statement-breakpoint
SELECT radcore.audit_attach('opening_balance_lines', keep => array['opening_id', 'line_no', 'item_id', 'location_id', 'qty', 'value', 'units'],
  owner => 'opening_id', owner_table => 'opening_balances');
--> statement-breakpoint
REVOKE TRUNCATE ON radcore.opening_balances, radcore.opening_balance_lines FROM radcore_app;
--> statement-breakpoint
-- migration:approve (ADR-009 §9, §14): all-only and a second factor, since approving posts every opening balance; the
-- role-scope CHECKs above list it. The admin and the owner hold it, in each role's template too (RAD-83).
INSERT INTO radcore.role_grants (role, permission, scope)
SELECT g.role, 'migration:approve', 'all' FROM (VALUES ('admin'), ('owner')) AS g(role)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope)
SELECT g.role, 'migration:approve', 'all' FROM (VALUES ('admin'), ('owner')) AS g(role)
ON CONFLICT DO NOTHING;
