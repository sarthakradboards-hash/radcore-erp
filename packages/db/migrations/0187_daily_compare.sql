CREATE TABLE "radcore"."reconciliation_days" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_date" date NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"run_id" uuid NOT NULL,
	"problems" jsonb DEFAULT '[]'::jsonb NOT NULL,
	CONSTRAINT "ux_reconciliation_days_date" UNIQUE("business_date"),
	CONSTRAINT "ck_reconciliation_days_status" CHECK ("radcore"."reconciliation_days"."status" in ('queued', 'refused', 'compared'))
);
--> statement-breakpoint
CREATE TABLE "radcore"."reconciliation_runs" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_date" date NOT NULL,
	"figure" text NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"issue" text,
	"detail" text,
	"vyapar" numeric(18, 3),
	"radcore" numeric(18, 3),
	"difference" numeric(18, 3) GENERATED ALWAYS AS (coalesce(vyapar, 0) - coalesce(radcore, 0)) STORED NOT NULL,
	"needs_reason" boolean NOT NULL,
	"reason" text,
	CONSTRAINT "ux_reconciliation_runs_figure" UNIQUE NULLS NOT DISTINCT("business_date","figure","name","issue"),
	CONSTRAINT "ck_reconciliation_runs_name" CHECK (char_length("radcore"."reconciliation_runs"."name") <= 300),
	CONSTRAINT "ck_reconciliation_runs_detail" CHECK (char_length("radcore"."reconciliation_runs"."detail") <= 300),
	CONSTRAINT "ck_reconciliation_runs_vyapar" CHECK ("radcore"."reconciliation_runs"."vyapar" <> 'NaN'),
	CONSTRAINT "ck_reconciliation_runs_radcore" CHECK ("radcore"."reconciliation_runs"."radcore" <> 'NaN'),
	CONSTRAINT "ck_reconciliation_runs_reason" CHECK (char_length("radcore"."reconciliation_runs"."reason") <= 500),
	CONSTRAINT "ck_reconciliation_runs_figure" CHECK ("radcore"."reconciliation_runs"."figure" ~ '^[a-z_]+([.][a-z_]+)?$'),
	CONSTRAINT "ck_reconciliation_runs_issue" CHECK ("radcore"."reconciliation_runs"."issue" in ('only_vyapar', 'only_radcore', 'amount', 'party', 'tax_head', 'date')),
	CONSTRAINT "ck_reconciliation_runs_difference" CHECK ("radcore"."reconciliation_runs"."difference" <> 'NaN')
);
--> statement-breakpoint
ALTER TABLE "radcore"."reconciliation_runs" ADD CONSTRAINT "fk_reconciliation_runs_day" FOREIGN KEY ("business_date") REFERENCES "radcore"."reconciliation_days"("business_date") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_reconciliation_runs_date" ON "radcore"."reconciliation_runs" USING btree ("business_date");--> statement-breakpoint
CREATE VIEW "radcore"."v_buying_document_refs" AS (select 'purchase_bills'::text as document_table, b.id as document_id, b.supplier_invoice_number as number, b.party_id
  from radcore.purchase_bills b where b.status <> 'draft'
  union all
  select 'expenses'::text, e.id, e.supplier_invoice_number, e.party_id from radcore.expenses e where e.status <> 'draft'
  union all
  select 'supplier_returns'::text, r.id, r.number, r.party_id from radcore.supplier_returns r where r.status <> 'draft'
  union all
  select 'supplier_credits'::text, c.id, c.note_number, c.party_id from radcore.supplier_credits c where c.status <> 'draft');--> statement-breakpoint
CREATE VIEW "radcore"."v_stock_daily" AS (select m.item_id, i.name, m.business_date, sum(case when m.direction = 'out' then -m.qty else m.qty end) as qty
  from radcore.stock_movements m join radcore.items i on i.id = m.item_id
  group by m.item_id, i.name, m.business_date);
--> statement-breakpoint
-- RAD-167 (ADR-009 §14): the parallel month's days and their rows. A day is never removed; its rows are replaced by each
-- compare. A row's name and detail may name a party, so they and the reason aren't kept past retention.
SELECT radcore.audit_attach('reconciliation_days', keep => array['business_date', 'status', 'run_id'], redact => array['problems']);
--> statement-breakpoint
SELECT radcore.audit_attach('reconciliation_runs', keep => array['business_date', 'figure', 'issue', 'vyapar', 'radcore', 'difference', 'needs_reason'], redact => array['name', 'detail', 'reason']);
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON radcore.reconciliation_days FROM radcore_app;
--> statement-breakpoint
-- RAD-24's rule for a view's migration: no writing through a view.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON radcore.v_buying_document_refs FROM radcore_app;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON radcore.v_stock_daily FROM radcore_app;
