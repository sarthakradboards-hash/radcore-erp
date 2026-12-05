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
DROP VIEW "radcore"."v_schema_missing_triggers";--> statement-breakpoint
ALTER TABLE "radcore"."channel_stock_dirty" ADD CONSTRAINT "channel_stock_dirty_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "radcore"."items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."channel_stock_dirty" ADD CONSTRAINT "channel_stock_dirty_location_id_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "radcore"."locations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."channel_stock_pushes" ADD CONSTRAINT "channel_stock_pushes_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "radcore"."items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_channel_stock_dirty_location" ON "radcore"."channel_stock_dirty" USING btree ("location_id");--> statement-breakpoint
CREATE VIEW "radcore"."v_schema_missing_triggers" AS (select n.nspname::text as schema_name, c.relname::text as table_name, t.name::text as missing
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  cross join (values ('stamp_who_when'), ('audit_row')) as t(name)
  where c.relkind in ('r', 'p') and not c.relispartition
    and n.nspname not in ('pg_catalog', 'information_schema', 'pgboss', 'drizzle', 'radcore_ext', 'ratelimit')
    and left(n.nspname, 3) <> 'pg_'
    and not (t.name = 'audit_row' and n.nspname = 'radcore'
      and c.relname in ('audit_log', 'access_log', 'event_log', 'saved_once', 'jobs_outbox', 'webhook_deliveries', 'sessions',
        'change_reasons', 'user_sign_ins', 'number_counters', 'pending_document_checks', 'stock_positions', 'channel_stock_dirty', 'notifications'))
    and not exists (select 1 from pg_catalog.pg_trigger g
      where g.tgrelid = c.oid and g.tgname = t.name and not g.tgisinternal));
-- RAD-24's rule for a view's migration: no writing through a view, since a simple view writes as its owner.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON "radcore"."v_schema_missing_triggers" FROM radcore_app;
--> statement-breakpoint
-- RAD-199 (M7-04; ADR-013 §6). Audited like every table (ADR-005 §5, §7c).
-- The marks are machinery (ADR-005 §7c): the who-and-when trigger only; the movement they mark is audited itself.
SELECT radcore.audit_attach('channel_stock_dirty', capture => false);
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
