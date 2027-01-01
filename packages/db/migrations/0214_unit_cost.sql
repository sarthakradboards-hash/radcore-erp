ALTER TABLE "radcore"."unit_events" DROP CONSTRAINT "ck_unit_events_kind";--> statement-breakpoint
ALTER TABLE "radcore"."unit_events" ADD COLUMN "value" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "radcore"."unit_events" ADD COLUMN "revalue_movement_id" uuid;--> statement-breakpoint
ALTER TABLE "radcore"."unit_events" ADD COLUMN "revalue_direction" text GENERATED ALWAYS AS ('revalue') STORED NOT NULL;--> statement-breakpoint
ALTER TABLE "radcore"."units" ADD COLUMN "cost" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "radcore"."unit_events" ADD CONSTRAINT "fk_unit_events_revalue" FOREIGN KEY ("revalue_movement_id","revalue_direction") REFERENCES "radcore"."stock_movements"("id","direction") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_unit_events_revalue" ON "radcore"."unit_events" USING btree ("revalue_movement_id","revalue_direction");--> statement-breakpoint
ALTER TABLE "radcore"."unit_events" ADD CONSTRAINT "ck_unit_events_value" CHECK ("radcore"."unit_events"."value" <> 'NaN');--> statement-breakpoint
ALTER TABLE "radcore"."unit_events" ADD CONSTRAINT "ck_unit_events_revalue" CHECK (("radcore"."unit_events"."kind" = 'revalued') = ("radcore"."unit_events"."revalue_movement_id" is not null));--> statement-breakpoint
ALTER TABLE "radcore"."unit_events" ADD CONSTRAINT "ck_unit_events_kind" CHECK ("radcore"."unit_events"."kind" in ('received', 'moved', 'reserved', 'released', 'delivered',
    'delivery_returned', 'returned', 'returned_to_supplier', 'sent_to_job_work', 'received_from_job_work',
    'condition_changed', 'chassis_recorded', 'taken_in', 'handed_back', 'scrapped', 'revalued'));--> statement-breakpoint
ALTER TABLE "radcore"."units" ADD CONSTRAINT "ck_units_cost" CHECK ("radcore"."units"."cost" >= 0 and "radcore"."units"."cost" <> 'NaN');
--> statement-breakpoint
-- D-105 (RAD-278; ADR-006 §4): a serialised item is costed unit by unit.
INSERT INTO radcore.unit_event_rules (kind, from_ownership) VALUES ('revalued', 'ours');
--> statement-breakpoint
-- Fires after apply_unit_event (by name), which has found or made the unit and left its cost alone: only this writes it.
-- A unit leaving, moving or coming back from a sale moves at what it's worth; one coming in takes the event's value, else
-- its share of the movement. The commit check holds the sums either way.
CREATE FUNCTION radcore.cost_unit_event() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, radcore, pg_temp AS $$
DECLARE
  worth numeric;
BEGIN
  SELECT cost INTO worth FROM radcore.units WHERE id = NEW.unit_id;
  IF NEW.kind = 'revalued' THEN
    IF NEW.value IS NULL OR coalesce(worth, 0) + NEW.value < 0 OR NOT EXISTS (SELECT 1 FROM radcore.stock_movements m
         WHERE m.id = NEW.revalue_movement_id AND m.item_id = NEW.item_id AND m.location_id = NEW.location_id) THEN
      RAISE EXCEPTION 'unit %: it can''t be revalued by that', NEW.serial_no USING ERRCODE = 'RA008';
    END IF;
    UPDATE radcore.units SET cost = coalesce(cost, 0) + NEW.value WHERE id = NEW.unit_id;
  ELSIF NEW.out_movement_id IS NOT NULL OR (NEW.kind IN ('returned', 'delivery_returned') AND worth IS NOT NULL) THEN
    IF NEW.value IS NOT NULL AND NEW.value IS DISTINCT FROM worth THEN
      RAISE EXCEPTION 'unit %: it moves at what it''s worth', NEW.serial_no USING ERRCODE = 'RA008';
    END IF;
    NEW.value := worth;
  ELSIF NEW.in_movement_id IS NOT NULL THEN
    NEW.value := coalesce(NEW.value, (SELECT round(value / qty, 2) FROM radcore.stock_movements WHERE id = NEW.in_movement_id));
    UPDATE radcore.units SET cost = NEW.value WHERE id = NEW.unit_id;
  ELSE
    NEW.value := NULL;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION radcore.cost_unit_event() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER cost_unit_event BEFORE INSERT ON radcore.unit_events FOR EACH ROW EXECUTE FUNCTION radcore.cost_unit_event();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION radcore.note_unit_documents() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, radcore, pg_temp AS $$
BEGIN
  INSERT INTO radcore.pending_document_checks (table_name, document_id)
    SELECT DISTINCT m.source_table, m.source_id FROM new_rows n
      JOIN radcore.stock_movements m ON m.id IN (n.out_movement_id, n.in_movement_id, n.revalue_movement_id)
    ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
--> statement-breakpoint
-- check_document as 0064 left it, with the units' values (D-105) after their counts.
CREATE OR REPLACE FUNCTION radcore.check_document(doc_table text, doc_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, radcore, pg_temp AS $$
DECLARE
  bad record;
BEGIN
  SELECT t.item_id, t.location_id, sum(t.moved) AS moved, sum(t.booked) AS booked INTO bad FROM (
    SELECT m.item_id, m.location_id, CASE m.direction WHEN 'out' THEN -m.value ELSE m.value END AS moved, 0::numeric AS booked
      FROM radcore.stock_movements m WHERE m.source_table = doc_table AND m.source_id = doc_id
    UNION ALL
    SELECT l.item_id, l.location_id, 0::numeric, l.debit - l.credit
      FROM radcore.journal_lines l JOIN radcore.journal_entries e ON e.id = l.entry_id
      WHERE e.source_table = doc_table AND e.source_id = doc_id AND l.account_control_kind = 'stock') t
    GROUP BY t.item_id, t.location_id HAVING sum(t.moved) <> sum(t.booked) LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'document % %: its stock at item % and location % moved %, but its books show %', doc_table, doc_id,
      bad.item_id, bad.location_id, bad.moved, bad.booked USING ERRCODE = 'RA007';
  END IF;
  SELECT m.id, m.qty, (SELECT count(*) FROM radcore.unit_events e WHERE e.out_movement_id = m.id OR e.in_movement_id = m.id) AS n
    INTO bad FROM radcore.stock_movements m JOIN radcore.items i ON i.id = m.item_id AND i.serialised
    WHERE m.source_table = doc_table AND m.source_id = doc_id AND m.direction <> 'revalue'
      AND (SELECT count(*) FROM radcore.unit_events e WHERE e.out_movement_id = m.id OR e.in_movement_id = m.id) <> m.qty
    LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'stock movement %: % units for a quantity of %', bad.id, bad.n, bad.qty USING ERRCODE = 'RA007';
  END IF;
  SELECT b.movement_id, b.batch_id, b.qty INTO bad FROM radcore.stock_movement_batches b
    JOIN radcore.stock_movements m ON m.id = b.movement_id JOIN radcore.items i ON i.id = m.item_id AND i.serialised
    WHERE m.source_table = doc_table AND m.source_id = doc_id
      AND (SELECT count(*) FROM radcore.unit_events e JOIN radcore.units u ON u.id = e.unit_id
           WHERE (e.out_movement_id = m.id OR e.in_movement_id = m.id) AND u.batch_id IS NOT DISTINCT FROM b.batch_id) <> b.qty
    LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'stock movement %: its units in batch % don''t number %', bad.movement_id, bad.batch_id, bad.qty
      USING ERRCODE = 'RA007';
  END IF;
  -- D-105: a serialised movement's value is its units' values. A movement from before units had costs is skipped: its
  -- events carry none, and every event written since carries one.
  SELECT m.id, m.value INTO bad FROM radcore.stock_movements m JOIN radcore.items i ON i.id = m.item_id AND i.serialised
    CROSS JOIN LATERAL (SELECT coalesce(sum(e.value), 0) AS units, bool_or(e.value IS NULL) AS old FROM radcore.unit_events e
      WHERE e.out_movement_id = m.id OR e.in_movement_id = m.id OR e.revalue_movement_id = m.id) u
    WHERE m.source_table = doc_table AND m.source_id = doc_id AND u.old IS NOT TRUE AND u.units <> m.value LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'stock movement %: its units don''t add up to %', bad.id, bad.value USING ERRCODE = 'RA007';
  END IF;
  -- And each place it touched holds the costs of the units there.
  SELECT t.item_id, t.location_id INTO bad FROM (
    SELECT DISTINCT m.item_id, m.location_id FROM radcore.stock_movements m JOIN radcore.items i ON i.id = m.item_id AND i.serialised
      WHERE m.source_table = doc_table AND m.source_id = doc_id) t
    WHERE (SELECT coalesce(sum(CASE x.direction WHEN 'out' THEN -x.value ELSE x.value END), 0) FROM radcore.stock_movements x
             WHERE x.item_id = t.item_id AND x.location_id = t.location_id)
       <> (SELECT coalesce(sum(u.cost), 0) FROM radcore.units u
             WHERE u.item_id = t.item_id AND u.location_id = t.location_id AND u.ownership = 'ours')
    LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'item % at location %: its stock value isn''t the cost of the units there', bad.item_id, bad.location_id
      USING ERRCODE = 'RA007';
  END IF;
  IF doc_table = 'invoices' THEN
    SELECT h.total, s.lines INTO bad FROM radcore.invoices h
      CROSS JOIN LATERAL (SELECT coalesce(sum(l.taxable), 0) AS taxable, coalesce(sum(l.cgst), 0) AS cgst, coalesce(sum(l.sgst), 0) AS sgst,
        coalesce(sum(l.igst), 0) AS igst, coalesce(sum(l.cess_ad_valorem + l.cess_per_unit_amount), 0) AS cess,
        coalesce(sum(l.line_total), 0) AS lines FROM radcore.invoice_lines l WHERE l.invoice_id = h.id) s
      WHERE h.id = doc_id AND h.status <> 'draft' AND (h.taxable <> s.taxable OR h.cgst <> s.cgst OR h.sgst <> s.sgst
        OR h.igst <> s.igst OR h.cess <> s.cess OR h.total <> s.lines + h.round_off);
    IF FOUND THEN
      RAISE EXCEPTION 'invoice %: its header (total %) doesn''t match its lines (%) and round-off', doc_id, bad.total, bad.lines
        USING ERRCODE = 'RA006', CONSTRAINT = 'invoice_lines_total';
    END IF;
  END IF;
  IF doc_table = 'credit_notes' THEN
    SELECT h.total, s.lines INTO bad FROM radcore.credit_notes h
      CROSS JOIN LATERAL (SELECT coalesce(sum(l.taxable), 0) AS taxable, coalesce(sum(l.cgst), 0) AS cgst, coalesce(sum(l.sgst), 0) AS sgst,
        coalesce(sum(l.igst), 0) AS igst, coalesce(sum(l.line_total), 0) AS lines FROM radcore.credit_note_lines l WHERE l.credit_note_id = h.id) s
      WHERE h.id = doc_id AND h.status <> 'draft' AND (h.taxable <> s.taxable OR h.cgst <> s.cgst OR h.sgst <> s.sgst
        OR h.igst <> s.igst OR h.total <> s.lines + h.round_off);
    IF FOUND THEN
      RAISE EXCEPTION 'credit note %: its header (total %) doesn''t match its lines (%) and round-off', doc_id, bad.total, bad.lines
        USING ERRCODE = 'RA006', CONSTRAINT = 'credit_note_lines_total';
    END IF;
  END IF;
END $$;
--> statement-breakpoint
SELECT set_config('app.principal', 'system:migrate', true);
--> statement-breakpoint
SELECT radcore.audit_attach('units', keep => array['item_id', 'serial_no', 'serial_key', 'ownership', 'condition',
  'promised_to', 'location_id', 'sale_line_id', 'batch_id', 'chassis_no', 'chassis_key', 'cost']);
--> statement-breakpoint
SELECT radcore.audit_attach('unit_events', keep => array['unit_id', 'item_id', 'serial_no', 'kind', 'source_table',
  'source_id', 'business_date', 'posted_at', 'fy_start', 'out_movement_id', 'out_direction', 'in_movement_id',
  'in_direction', 'location_id', 'condition', 'promised_to', 'sale_line_id', 'batch_id', 'chassis_no', 'reason_id',
  'value', 'revalue_movement_id', 'revalue_direction']);
--> statement-breakpoint
-- Units already here each take an equal share of their place's value, the last (by serial) the remainder. Nothing moves
-- and nothing is posted. A place whose quantity isn't its count of our units, or that holds value with none, stops this.
DO $$
DECLARE
  bad record;
BEGIN
  SELECT p.item_id, p.location_id, p.qty, p.value, coalesce(n.units, 0) AS units INTO bad FROM (
    SELECT m.item_id, m.location_id, sum(CASE m.direction WHEN 'in' THEN m.qty WHEN 'out' THEN -m.qty ELSE 0 END) AS qty,
        sum(CASE m.direction WHEN 'out' THEN -m.value ELSE m.value END) AS value
      FROM radcore.stock_movements m JOIN radcore.items i ON i.id = m.item_id AND i.serialised GROUP BY 1, 2) p
    LEFT JOIN (SELECT item_id, location_id, count(*) AS units FROM radcore.units WHERE ownership = 'ours' GROUP BY 1, 2) n
      USING (item_id, location_id)
    WHERE p.qty <> coalesce(n.units, 0) OR (coalesce(n.units, 0) = 0 AND p.value <> 0) LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'item % at location %: % units for a quantity of % worth %', bad.item_id, bad.location_id, bad.units, bad.qty, bad.value;
  END IF;
END $$;
--> statement-breakpoint
UPDATE radcore.units u SET cost = CASE WHEN r.n = r.units THEN p.value - round(p.value / r.units, 2) * (r.units - 1)
    ELSE round(p.value / r.units, 2) END
  FROM (SELECT id, item_id, location_id, row_number() OVER (PARTITION BY item_id, location_id ORDER BY serial_key) AS n,
          count(*) OVER (PARTITION BY item_id, location_id) AS units FROM radcore.units WHERE ownership = 'ours') r,
    (SELECT item_id, location_id, sum(CASE direction WHEN 'out' THEN -value ELSE value END) AS value
       FROM radcore.stock_movements GROUP BY 1, 2) p
  WHERE u.id = r.id AND p.item_id = r.item_id AND p.location_id = r.location_id;
