CREATE TABLE "radcore"."import_shipment_costs" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shipment_id" uuid NOT NULL,
	"line_no" smallint NOT NULL,
	"kind" text NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"note" text,
	CONSTRAINT "ck_import_shipment_costs_amount" CHECK ("radcore"."import_shipment_costs"."amount" >= 0 and "radcore"."import_shipment_costs"."amount" <> 'NaN'),
	CONSTRAINT "ck_import_shipment_costs_note" CHECK (char_length("radcore"."import_shipment_costs"."note") <= 200),
	CONSTRAINT "ck_import_shipment_costs_kind" CHECK ("radcore"."import_shipment_costs"."kind" in ('freight', 'duty', 'insurance', 'clearing', 'other')),
	CONSTRAINT "ck_import_shipment_costs_positive" CHECK ("radcore"."import_shipment_costs"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "radcore"."import_shipment_receipts" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shipment_id" uuid NOT NULL,
	"receipt_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "radcore"."import_shipments" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_date" date NOT NULL,
	"reference" text NOT NULL,
	"notes" text,
	CONSTRAINT "ck_import_shipments_reference" CHECK (char_length("radcore"."import_shipments"."reference") <= 60),
	CONSTRAINT "ck_import_shipments_notes" CHECK (char_length("radcore"."import_shipments"."notes") <= 500)
);
--> statement-breakpoint
ALTER TABLE "radcore"."import_shipment_costs" ADD CONSTRAINT "import_shipment_costs_shipment_id_import_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "radcore"."import_shipments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."import_shipment_receipts" ADD CONSTRAINT "import_shipment_receipts_shipment_id_import_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "radcore"."import_shipments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."import_shipment_receipts" ADD CONSTRAINT "import_shipment_receipts_receipt_id_goods_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "radcore"."goods_receipts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_import_shipment_costs_line" ON "radcore"."import_shipment_costs" USING btree ("shipment_id","line_no");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_import_shipment_receipts_receipt" ON "radcore"."import_shipment_receipts" USING btree ("receipt_id");--> statement-breakpoint
CREATE INDEX "ix_import_shipment_receipts_shipment" ON "radcore"."import_shipment_receipts" USING btree ("shipment_id");--> statement-breakpoint
CREATE INDEX "ix_import_shipments_date" ON "radcore"."import_shipments" USING btree ("business_date","created_at","id");--> statement-breakpoint
CREATE INDEX "ix_import_shipments_created_by" ON "radcore"."import_shipments" USING btree ("created_by");--> statement-breakpoint
-- RAD-278 (D-001 slice 3): a shipment's receipts and costs are its parts in the audit log.
SELECT radcore.audit_attach('import_shipments', keep => array['business_date', 'reference', 'notes']);--> statement-breakpoint
SELECT radcore.audit_attach('import_shipment_receipts', keep => array['shipment_id', 'receipt_id'], owner => 'shipment_id',
  owner_table => 'import_shipments');--> statement-breakpoint
SELECT radcore.audit_attach('import_shipment_costs', keep => array['shipment_id', 'line_no', 'kind', 'amount', 'note'], owner => 'shipment_id',
  owner_table => 'import_shipments');
