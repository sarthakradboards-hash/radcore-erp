-- RAD-278 D-045 (ADR-009 §13): a day's entries read in the order they were saved. The ledgers' and the day book's keys
-- gain posted_at, stamped by the clock so that one save's entries differ; the bodies are 0167's and 0049's, one line changed.
DROP INDEX "radcore"."ix_journal_entries_business_date";--> statement-breakpoint
DROP INDEX "radcore"."ix_journal_lines_account_date";--> statement-breakpoint
DROP INDEX "radcore"."ix_journal_lines_party_date";--> statement-breakpoint
CREATE INDEX "ix_journal_entries_business_date" ON "radcore"."journal_entries" USING btree ("business_date","posted_at","id");--> statement-breakpoint
CREATE INDEX "ix_journal_lines_account_date" ON "radcore"."journal_lines" USING btree ("account_id","business_date","posted_at","id");--> statement-breakpoint
CREATE INDEX "ix_journal_lines_party_date" ON "radcore"."journal_lines" USING btree ("party_id","business_date","posted_at","id") WHERE "radcore"."journal_lines"."party_id" is not null;--> statement-breakpoint
CREATE OR REPLACE FUNCTION radcore.guard_journal_entry() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, radcore, pg_temp AS $$
DECLARE
  locked date;
  filed radcore.gst_filed_lock%ROWTYPE;
  original date;
BEGIN
  NEW.posted_at := clock_timestamp();
  NEW.tx_id := pg_current_xact_id()::text::bigint;
  SELECT locked_through INTO locked FROM radcore.period_lock WHERE id = 1;
  IF locked IS NOT NULL AND NEW.business_date <= locked
     AND NOT (NEW.kind = 'year_close' AND NEW.source_table = 'year_closes' AND EXISTS (
       SELECT 1 FROM radcore.year_closes c
       WHERE c.id = NEW.source_id AND NEW.business_date = (c.fy_start + interval '1 year' - interval '1 day')::date)) THEN
    RAISE EXCEPTION 'the books are locked through %, so nothing posts on %', locked, NEW.business_date USING ERRCODE = 'RA003';
  END IF;
  SELECT * INTO filed FROM radcore.gst_filed_lock WHERE id = 1;
  IF NEW.kind IN ('invoice', 'credit_note') AND filed.gstr1_through IS NOT NULL AND NEW.business_date <= filed.gstr1_through THEN
    RAISE EXCEPTION 'GSTR-1 is filed through %, so no % posts on %', filed.gstr1_through, NEW.kind, NEW.business_date USING ERRCODE = 'RA010';
  END IF;
  IF NEW.kind IN ('invoice', 'credit_note', 'purchase_bill', 'supplier_return', 'supplier_credit', 'expense', 'gst_payment', 'gst_settlement')
     AND filed.gstr3b_through IS NOT NULL
     AND NEW.business_date <= filed.gstr3b_through THEN
    RAISE EXCEPTION 'GSTR-3B is filed through %, so no % posts on %', filed.gstr3b_through, NEW.kind, NEW.business_date USING ERRCODE = 'RA010';
  END IF;
  IF NEW.reverses_entry_id IS NOT NULL AND NEW.kind IN ('invoice', 'credit_note') AND filed.gstr1_through IS NOT NULL THEN
    SELECT business_date INTO original FROM radcore.journal_entries WHERE id = NEW.reverses_entry_id;
    IF original <= filed.gstr1_through THEN
      RAISE EXCEPTION 'GSTR-1 is filed through %, so the % of % is corrected, not cancelled', filed.gstr1_through, NEW.kind, original
        USING ERRCODE = 'RA010';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION radcore.guard_journal_line() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, radcore, pg_temp AS $$
BEGIN
  NEW.posted_at := clock_timestamp();
  IF NOT EXISTS (SELECT 1 FROM radcore.journal_entries e
                 WHERE e.id = NEW.entry_id AND e.tx_id = pg_current_xact_id()::text::bigint) THEN
    RAISE EXCEPTION 'a journal line is written with its entry, never added to a posted one' USING ERRCODE = 'RA001';
  END IF;
  IF NEW.entry_kind <> 'year_close'
     AND EXISTS (SELECT 1 FROM radcore.accounts a WHERE a.id = NEW.account_id AND NOT a.active)
     AND NOT EXISTS (SELECT 1 FROM radcore.journal_entries e WHERE e.id = NEW.entry_id AND e.reverses_entry_id IS NOT NULL) THEN
    RAISE EXCEPTION 'account % is switched off: only a reversal or the year-end close posts to it', NEW.account_id
      USING ERRCODE = 'RA009';
  END IF;
  RETURN NEW;
END $$;
