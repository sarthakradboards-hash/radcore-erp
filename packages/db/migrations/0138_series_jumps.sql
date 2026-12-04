CREATE TABLE "radcore"."series_jumps" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"series" text NOT NULL,
	"from_number" integer NOT NULL,
	"to_number" integer NOT NULL,
	"reason" text NOT NULL,
	CONSTRAINT "ck_series_jumps_reason" CHECK (char_length("radcore"."series_jumps"."reason") <= 500),
	CONSTRAINT "ck_series_jumps_forward" CHECK ("radcore"."series_jumps"."to_number" > "radcore"."series_jumps"."from_number")
);
--> statement-breakpoint
CREATE INDEX "ix_series_jumps_series" ON "radcore"."series_jumps" USING btree ("series","from_number");--> statement-breakpoint
CREATE TABLE "radcore"."settable_series" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"series" text PRIMARY KEY NOT NULL,
	"prefix" text NOT NULL
);
--> statement-breakpoint
-- ADR-011 §3 (RAD-180): the Service No never resets, and an admin may move it forward to carry on from ServiceFlow's
-- numbers. Only a series in settable_series may jump; migrations write it, the app login reads it. A jump is
-- recorded only by set_series_next (below); the app login reads series_jumps, never writes it.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON radcore.settable_series, radcore.series_jumps FROM radcore_app;
--> statement-breakpoint
SELECT radcore.audit_attach('settable_series', keep => array['prefix']);
--> statement-breakpoint
SELECT set_config('app.principal', 'system:migrate', true);--> statement-breakpoint
INSERT INTO radcore.settable_series (series, prefix) VALUES ('service.job', 'S');
--> statement-breakpoint
SELECT radcore.audit_attach('series_jumps', keep => array['series', 'from_number', 'to_number', 'reason']);
--> statement-breakpoint
-- 0060's step, plus the jump: on a never-reset counter (year 'all') `last` keeps the value written only when the
-- writer is number_counters' owner (set_series_next runs as it; the app login can't become it) and only forward, so
-- an owner's draw (last = last) still steps by one. Any other write steps by one.
CREATE OR REPLACE FUNCTION radcore.number_counter_step() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, radcore, pg_temp AS $$
DECLARE
  jump boolean := NEW.financial_year = 'all'
    AND current_user = (SELECT pg_get_userbyid(c.relowner) FROM pg_class c WHERE c.oid = 'radcore.number_counters'::regclass);
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT jump THEN
      NEW.last := CASE WHEN NEW.last = 0 THEN 0 ELSE 1 END;
    END IF;
    NEW.prefix := coalesce((SELECT p.prefix FROM radcore.series_prefixes p WHERE p.series = NEW.series
      AND p.from_year <= NEW.financial_year ORDER BY p.from_year DESC LIMIT 1), NEW.prefix);
  ELSIF NEW.series IS DISTINCT FROM OLD.series OR NEW.financial_year IS DISTINCT FROM OLD.financial_year THEN
    RAISE EXCEPTION 'a number counter keeps its series and year' USING ERRCODE = 'RA001';
  ELSIF NEW.prefix IS DISTINCT FROM OLD.prefix THEN
    -- A prefix change, only before the year's first number (series_in_use, said first by the service).
    IF OLD.last <> 0 THEN
      RAISE EXCEPTION 'a year''s prefix is the one its first number took' USING ERRCODE = 'RA001';
    END IF;
    NEW.last := 0;
  ELSIF jump AND NEW.last > OLD.last THEN
    NEW.prefix := OLD.prefix;
  ELSE
    NEW.last := OLD.last + 1;
    NEW.prefix := OLD.prefix;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- The one way to move a counter forward: a series in settable_series, on its never-reset row (year 'all'), past its
-- next number. It takes the series' turn itself (nextNumber's advisory lock), then the row, so a direct call can't
-- race a draw; it makes the row if nothing is drawn yet, and records the jump in the same transaction.
CREATE FUNCTION radcore.set_series_next(series text, next integer, reason text) RETURNS void LANGUAGE plpgsql
SECURITY DEFINER SET search_path = pg_catalog, radcore, pg_temp AS $$
DECLARE
  was integer;
  pre text;
BEGIN
  SELECT s.prefix INTO pre FROM radcore.settable_series s WHERE s.series = $1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'series % can''t be set', $1 USING ERRCODE = 'RA001';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('numbering.' || $1, 0));
  INSERT INTO radcore.number_counters AS c (series, financial_year, prefix, last) VALUES ($1, 'all', pre, 0) ON CONFLICT DO NOTHING;
  SELECT c.last INTO was FROM radcore.number_counters c WHERE c.series = $1 AND c.financial_year = 'all' FOR UPDATE;
  IF $2 <= was + 1 THEN
    RAISE EXCEPTION 'a series moves forward only, past %', was + 1 USING ERRCODE = 'RA001';
  END IF;
  INSERT INTO radcore.series_jumps (series, from_number, to_number, reason) VALUES ($1, was + 1, $2, $3);
  UPDATE radcore.number_counters c SET last = $2 - 1 WHERE c.series = $1 AND c.financial_year = 'all';
END $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION radcore.set_series_next(text, integer, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION radcore.set_series_next(text, integer, text) TO radcore_app;
