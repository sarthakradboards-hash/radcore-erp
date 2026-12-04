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
-- ADR-011 §3 (RAD-180): the Service No never resets, and an admin may move it forward to carry on from ServiceFlow's
-- numbers. A jump is written only by set_series_next (below); the app login can read it, never write it.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON radcore.series_jumps FROM radcore_app;
--> statement-breakpoint
SELECT radcore.audit_attach('series_jumps', keep => array['series', 'from_number', 'to_number', 'reason']);
--> statement-breakpoint
-- 0060's step, plus the jump: `last` moves past the next number only when set_series_next wrote the series_jumps row
-- naming exactly that move (a counter only rises, so an old jump never matches again). Any other value still steps one.
CREATE OR REPLACE FUNCTION radcore.number_counter_step() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, radcore, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.last := CASE WHEN NEW.last = 0 THEN 0 ELSE 1 END;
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
  ELSIF NEW.last > OLD.last AND EXISTS (SELECT 1 FROM radcore.series_jumps j WHERE j.series = NEW.series
      AND j.from_number = OLD.last + 1 AND j.to_number = NEW.last + 1) THEN
    NEW.prefix := OLD.prefix;
  ELSE
    NEW.last := OLD.last + 1;
    NEW.prefix := OLD.prefix;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- The one way to move a counter forward: a series that never resets (year key 'all'), past its next number. It takes
-- the series' turn first (nextNumber's advisory lock), so it can't race a draw, and makes the row if nothing is drawn.
-- lib-platform calls it only for a series declared settable, after its own check (behind_last_number).
CREATE FUNCTION radcore.set_series_next(series text, prefix text, next integer, reason text) RETURNS void LANGUAGE plpgsql
SECURITY DEFINER SET search_path = pg_catalog, radcore, pg_temp AS $$
DECLARE
  was integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('numbering.' || $1, 0));
  INSERT INTO radcore.number_counters AS c (series, financial_year, prefix, last) VALUES ($1, 'all', $2, 0) ON CONFLICT DO NOTHING;
  SELECT c.last INTO was FROM radcore.number_counters c WHERE c.series = $1 AND c.financial_year = 'all' FOR UPDATE;
  IF $3 <= was + 1 THEN
    RAISE EXCEPTION 'a series moves forward only, past %', was + 1 USING ERRCODE = 'RA001';
  END IF;
  INSERT INTO radcore.series_jumps (series, from_number, to_number, reason) VALUES ($1, was + 1, $3, $4);
  UPDATE radcore.number_counters c SET last = $3 - 1 WHERE c.series = $1 AND c.financial_year = 'all';
END $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION radcore.set_series_next(text, text, integer, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION radcore.set_series_next(text, text, integer, text) TO radcore_app;
