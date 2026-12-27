CREATE TABLE "radcore"."sales_order_texts" (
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
	CONSTRAINT "ck_sales_order_texts_kind" CHECK ("radcore"."sales_order_texts"."kind" in ('section', 'note') and char_length("radcore"."sales_order_texts"."text") between 1 and case "radcore"."sales_order_texts"."kind" when 'section' then 100 else 500 end),
	CONSTRAINT "ck_sales_order_texts_place" CHECK ("radcore"."sales_order_texts"."after_line" >= 0 and "radcore"."sales_order_texts"."seq" >= 0)
);
--> statement-breakpoint
CREATE TABLE "radcore"."sales_quote_texts" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"after_line" smallint NOT NULL,
	"seq" smallint NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"quote_id" uuid NOT NULL,
	CONSTRAINT "ck_sales_quote_texts_kind" CHECK ("radcore"."sales_quote_texts"."kind" in ('section', 'note') and char_length("radcore"."sales_quote_texts"."text") between 1 and case "radcore"."sales_quote_texts"."kind" when 'section' then 100 else 500 end),
	CONSTRAINT "ck_sales_quote_texts_place" CHECK ("radcore"."sales_quote_texts"."after_line" >= 0 and "radcore"."sales_quote_texts"."seq" >= 0)
);
--> statement-breakpoint
ALTER TABLE "radcore"."sales_order_texts" ADD CONSTRAINT "sales_order_texts_order_id_sales_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "radcore"."sales_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."sales_quote_texts" ADD CONSTRAINT "sales_quote_texts_quote_id_sales_quotes_id_fk" FOREIGN KEY ("quote_id") REFERENCES "radcore"."sales_quotes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_sales_order_texts_place" ON "radcore"."sales_order_texts" USING btree ("order_id","after_line","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_sales_quote_texts_place" ON "radcore"."sales_quote_texts" USING btree ("quote_id","after_line","seq");
--> statement-breakpoint
SELECT radcore.audit_attach('sales_quote_texts', keep => array['quote_id', 'after_line', 'seq', 'kind', 'text'], owner => 'quote_id', owner_table => 'sales_quotes');
--> statement-breakpoint
SELECT radcore.audit_attach('sales_order_texts', keep => array['order_id', 'after_line', 'seq', 'kind', 'text'], owner => 'order_id', owner_table => 'sales_orders');
