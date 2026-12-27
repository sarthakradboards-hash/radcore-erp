CREATE TABLE "radcore"."purchase_order_texts" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"after_line" smallint NOT NULL,
	"seq" smallint NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"order_id" uuid NOT NULL,
	CONSTRAINT "ck_purchase_order_texts_kind" CHECK ("radcore"."purchase_order_texts"."kind" in ('section', 'note') and char_length("radcore"."purchase_order_texts"."text") between 1 and case "radcore"."purchase_order_texts"."kind" when 'section' then 100 else 500 end),
	CONSTRAINT "ck_purchase_order_texts_place" CHECK ("radcore"."purchase_order_texts"."after_line" >= 0 and "radcore"."purchase_order_texts"."seq" >= 0)
);
--> statement-breakpoint
CREATE TABLE "radcore"."purchase_bill_texts" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"after_line" smallint NOT NULL,
	"seq" smallint NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"bill_id" uuid NOT NULL,
	CONSTRAINT "ck_purchase_bill_texts_kind" CHECK ("radcore"."purchase_bill_texts"."kind" in ('section', 'note') and char_length("radcore"."purchase_bill_texts"."text") between 1 and case "radcore"."purchase_bill_texts"."kind" when 'section' then 100 else 500 end),
	CONSTRAINT "ck_purchase_bill_texts_place" CHECK ("radcore"."purchase_bill_texts"."after_line" >= 0 and "radcore"."purchase_bill_texts"."seq" >= 0)
);
--> statement-breakpoint
ALTER TABLE "radcore"."purchase_order_texts" ADD CONSTRAINT "purchase_order_texts_order_id_purchase_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "radcore"."purchase_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."purchase_bill_texts" ADD CONSTRAINT "purchase_bill_texts_bill_id_purchase_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "radcore"."purchase_bills"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_purchase_order_texts_place" ON "radcore"."purchase_order_texts" USING btree ("order_id","after_line","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_purchase_bill_texts_place" ON "radcore"."purchase_bill_texts" USING btree ("bill_id","after_line","seq");--> statement-breakpoint
CREATE TRIGGER guard_document_line BEFORE INSERT OR UPDATE OR DELETE ON radcore.purchase_bill_texts
  FOR EACH ROW EXECUTE FUNCTION radcore.guard_document_line('purchase_bills', 'bill_id', 'draft');
--> statement-breakpoint
SELECT radcore.audit_attach('purchase_order_texts', keep => array['order_id', 'after_line', 'seq', 'kind', 'text'], owner => 'order_id', owner_table => 'purchase_orders');
--> statement-breakpoint
SELECT radcore.audit_attach('purchase_bill_texts', keep => array['bill_id', 'after_line', 'seq', 'kind', 'text'], owner => 'bill_id', owner_table => 'purchase_bills');
