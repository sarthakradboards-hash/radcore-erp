CREATE TABLE "radcore"."channel_stock_dirty" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"item_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"marked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_stock_dirty_item_id_location_id_pk" PRIMARY KEY("item_id","location_id")
);
--> statement-breakpoint
CREATE TABLE "radcore"."channel_stock_pushes" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"item_id" uuid PRIMARY KEY NOT NULL,
	"pushed_qty" numeric(18, 3),
	"error" text,
	CONSTRAINT "ck_channel_stock_pushes_pushed_qty" CHECK ("radcore"."channel_stock_pushes"."pushed_qty" >= 0 and "radcore"."channel_stock_pushes"."pushed_qty" <> 'NaN'),
	CONSTRAINT "ck_channel_stock_pushes_error" CHECK (char_length("radcore"."channel_stock_pushes"."error") <= 300),
	CONSTRAINT "ck_channel_stock_pushes_outcome" CHECK (("radcore"."channel_stock_pushes"."pushed_qty" is null) <> ("radcore"."channel_stock_pushes"."error" is null))
);
--> statement-breakpoint
ALTER TABLE "radcore"."channel_stock_dirty" ADD CONSTRAINT "channel_stock_dirty_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "radcore"."items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."channel_stock_dirty" ADD CONSTRAINT "channel_stock_dirty_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "radcore"."locations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."channel_stock_pushes" ADD CONSTRAINT "channel_stock_pushes_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "radcore"."items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_channel_stock_dirty_location" ON "radcore"."channel_stock_dirty" USING btree ("location_id");
--> statement-breakpoint
-- RAD-199 (M7-04; ADR-013 §6). Audited like every table (ADR-005 §5, §7c).
SELECT radcore.audit_attach('channel_stock_dirty', keep => array['item_id', 'location_id', 'marked_at']);
--> statement-breakpoint
SELECT radcore.audit_attach('channel_stock_pushes', keep => array['item_id', 'pushed_qty', 'error']);
--> statement-breakpoint
CREATE FUNCTION radcore.touch_marked_at() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, radcore AS $$
BEGIN
  NEW.marked_at := clock_timestamp();
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER touch_marked_at BEFORE UPDATE ON radcore.channel_stock_dirty FOR EACH ROW EXECUTE FUNCTION radcore.touch_marked_at();
--> statement-breakpoint
-- The marks and the last answers are only ever written by the push; nobody empties them.
REVOKE TRUNCATE ON radcore.channel_stock_dirty, radcore.channel_stock_pushes FROM radcore_app;
