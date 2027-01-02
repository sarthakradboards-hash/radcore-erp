ALTER TABLE "radcore"."delivery_returns" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "radcore"."delivery_returns" ADD CONSTRAINT "ck_delivery_returns_reason" CHECK (char_length("radcore"."delivery_returns"."reason") <= 500);
--> statement-breakpoint
SELECT radcore.audit_attach('delivery_returns', keep => array['status', 'number', 'delivery_id', 'party_id', 'owner', 'location_id',
  'business_date', 'notes', 'reason', 'posted_entry_id', 'cancelled_at', 'cancelled_by', 'cancel_reason', 'cancel_entry_id']);
--> statement-breakpoint
-- A delivery now writes the condition its event carries, as a move does, so undoing a return gives a unit back the one
-- it had (D-059).
CREATE OR REPLACE FUNCTION radcore.apply_unit_event() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, radcore, pg_temp AS $$
DECLARE
  u radcore.units%ROWTYPE;
  flagged boolean;
  serialised boolean;
  from_state text;
  m_item uuid;
  m_location uuid;
  m_kind text;
  dest uuid;
  locked date;
BEGIN
  NEW.posted_at := now();
  NEW.reason_id := nullif(current_setting('app.reason_id', true), '')::uuid;
  -- Nothing posts on or before the period lock (RA003), an event that moves no stock included (auditor-2 on #216).
  SELECT locked_through INTO locked FROM radcore.period_lock WHERE id = 1;
  IF locked IS NOT NULL AND NEW.business_date <= locked THEN
    RAISE EXCEPTION 'the books are locked through %, so no unit changes on %', locked, NEW.business_date USING ERRCODE = 'RA003';
  END IF;
  SELECT i.serialised, i.has_chassis INTO serialised, flagged FROM radcore.items i WHERE i.id = NEW.item_id;
  IF serialised IS NOT TRUE THEN
    RAISE EXCEPTION 'unit %: its item isn''t serialised', NEW.serial_no USING ERRCODE = 'RA008';
  END IF;
  SELECT * INTO u FROM radcore.units
    WHERE item_id = NEW.item_id AND serial_key = upper(regexp_replace(NEW.serial_no, '[[:space:]]', '', 'g')) FOR UPDATE;
  from_state := CASE WHEN FOUND THEN u.ownership ELSE 'none' END;
  IF NOT EXISTS (SELECT 1 FROM radcore.unit_event_rules r WHERE r.kind = NEW.kind AND r.from_ownership = from_state) THEN
    RAISE EXCEPTION 'unit %: % isn''t allowed while it''s %', NEW.serial_no, NEW.kind, from_state USING ERRCODE = 'RA008';
  END IF;
  dest := u.location_id;
  IF NEW.out_movement_id IS NOT NULL THEN
    SELECT m.item_id, m.location_id, l.kind INTO m_item, m_location, m_kind
      FROM radcore.stock_movements m JOIN radcore.locations l ON l.id = m.location_id WHERE m.id = NEW.out_movement_id;
    IF m_item <> NEW.item_id OR m_location IS DISTINCT FROM u.location_id THEN
      RAISE EXCEPTION 'unit %: its out movement isn''t from where it is', NEW.serial_no USING ERRCODE = 'RA008';
    END IF;
    IF NEW.kind = 'received_from_job_work' AND m_kind <> 'job_work' THEN
      RAISE EXCEPTION 'unit %: it comes back from a job worker''s location', NEW.serial_no USING ERRCODE = 'RA008';
    END IF;
    dest := NULL;
  END IF;
  IF NEW.in_movement_id IS NOT NULL THEN
    SELECT m.item_id, m.location_id, l.kind INTO m_item, m_location, m_kind
      FROM radcore.stock_movements m JOIN radcore.locations l ON l.id = m.location_id WHERE m.id = NEW.in_movement_id;
    IF m_item <> NEW.item_id THEN
      RAISE EXCEPTION 'unit %: its in movement is another item''s', NEW.serial_no USING ERRCODE = 'RA008';
    END IF;
    IF NEW.kind = 'sent_to_job_work' AND m_kind <> 'job_work' THEN
      RAISE EXCEPTION 'unit %: it goes to a job worker''s location', NEW.serial_no USING ERRCODE = 'RA008';
    END IF;
    dest := m_location;
  END IF;

  IF NEW.kind = 'received' THEN
    -- Its batch is one of its movement's (§4a), and a flagged item's vehicle comes with its chassis number.
    IF NOT EXISTS (SELECT 1 FROM radcore.stock_movement_batches b
                   WHERE b.movement_id = NEW.in_movement_id AND b.batch_id IS NOT DISTINCT FROM NEW.batch_id) THEN
      RAISE EXCEPTION 'unit %: its batch isn''t one its receipt brought in', NEW.serial_no USING ERRCODE = 'RA008';
    END IF;
    IF flagged AND NEW.chassis_no IS NULL THEN
      RAISE EXCEPTION 'unit %: its item has a chassis number, so it''s received with one', NEW.serial_no USING ERRCODE = 'RA008';
    END IF;
    IF from_state = 'none' THEN
      INSERT INTO radcore.units (item_id, serial_no, ownership, condition, location_id, batch_id, chassis_no)
        VALUES (NEW.item_id, NEW.serial_no, 'ours', coalesce(NEW.condition, 'new'), dest, NEW.batch_id, NEW.chassis_no)
        RETURNING * INTO u;
    ELSE
      UPDATE radcore.units SET ownership = 'ours', condition = coalesce(NEW.condition, 'new'), location_id = dest,
        batch_id = NEW.batch_id, chassis_no = coalesce(NEW.chassis_no, chassis_no), sale_line_id = NULL
        WHERE id = u.id RETURNING * INTO u;
    END IF;
  ELSIF NEW.kind = 'taken_in' THEN
    -- A customer's vehicle in for service: not our stock, so no movement and no batch; its chassis number is optional.
    IF NEW.location_id IS NULL OR (from_state = 'customer' AND u.location_id IS NOT NULL) THEN
      RAISE EXCEPTION 'unit %: it''s taken in to a location, once', NEW.serial_no USING ERRCODE = 'RA008';
    END IF;
    dest := NEW.location_id;
    IF from_state = 'none' THEN
      INSERT INTO radcore.units (item_id, serial_no, ownership, condition, location_id, chassis_no)
        VALUES (NEW.item_id, NEW.serial_no, 'customer', coalesce(NEW.condition, 'used'), dest, NEW.chassis_no)
        RETURNING * INTO u;
    ELSE
      UPDATE radcore.units SET location_id = dest, condition = coalesce(NEW.condition, condition),
        chassis_no = coalesce(NEW.chassis_no, chassis_no) WHERE id = u.id RETURNING * INTO u;
    END IF;
  ELSIF NEW.kind = 'handed_back' THEN
    IF u.location_id IS NULL THEN
      RAISE EXCEPTION 'unit %: it isn''t here to hand back', NEW.serial_no USING ERRCODE = 'RA008';
    END IF;
    dest := NULL;
    UPDATE radcore.units SET location_id = NULL WHERE id = u.id RETURNING * INTO u;
  ELSIF NEW.kind IN ('moved', 'sent_to_job_work', 'received_from_job_work') THEN
    UPDATE radcore.units SET location_id = dest, condition = coalesce(NEW.condition, condition) WHERE id = u.id RETURNING * INTO u;
  ELSIF NEW.kind = 'reserved' THEN
    IF NEW.promised_to IS NULL OR u.promised_to IS NOT NULL THEN
      RAISE EXCEPTION 'unit %: it''s promised once, to one order line', NEW.serial_no USING ERRCODE = 'RA008';
    END IF;
    UPDATE radcore.units SET promised_to = NEW.promised_to WHERE id = u.id RETURNING * INTO u;
  ELSIF NEW.kind = 'released' THEN
    IF u.promised_to IS NULL THEN
      RAISE EXCEPTION 'unit %: it isn''t promised', NEW.serial_no USING ERRCODE = 'RA008';
    END IF;
    UPDATE radcore.units SET promised_to = NULL WHERE id = u.id RETURNING * INTO u;
  ELSIF NEW.kind = 'delivered' THEN
    -- Not promised to another order line, on its delivery line, and with its chassis number if its item has the flag.
    IF u.promised_to IS NOT NULL AND u.promised_to IS DISTINCT FROM NEW.promised_to THEN
      RAISE EXCEPTION 'unit %: it''s promised to another order', NEW.serial_no USING ERRCODE = 'RA008';
    END IF;
    IF NEW.sale_line_id IS NULL THEN
      RAISE EXCEPTION 'unit %: a delivery names its line', NEW.serial_no USING ERRCODE = 'RA008';
    END IF;
    IF flagged AND u.chassis_no IS NULL THEN
      RAISE EXCEPTION 'unit %: its item has a chassis number, so it leaves with one', NEW.serial_no USING ERRCODE = 'RA008';
    END IF;
    UPDATE radcore.units SET ownership = 'customer', location_id = NULL, sale_line_id = NEW.sale_line_id, promised_to = NULL,
      condition = coalesce(NEW.condition, condition)
      WHERE id = u.id RETURNING * INTO u;
  ELSIF NEW.kind IN ('delivery_returned', 'returned') THEN
    -- Back from a sale of ours: the sale is cleared (RC-128), which ends the warranty that came from it.
    IF u.sale_line_id IS NULL OR u.location_id IS NOT NULL THEN
      RAISE EXCEPTION 'unit %: only a unit we sold comes back', NEW.serial_no USING ERRCODE = 'RA008';
    END IF;
    UPDATE radcore.units SET ownership = 'ours', location_id = dest, sale_line_id = NULL, condition = coalesce(NEW.condition, condition)
      WHERE id = u.id RETURNING * INTO u;
  ELSIF NEW.kind IN ('returned_to_supplier', 'scrapped') THEN
    IF u.promised_to IS NOT NULL THEN
      RAISE EXCEPTION 'unit %: it''s promised to an order', NEW.serial_no USING ERRCODE = 'RA008';
    END IF;
    UPDATE radcore.units SET ownership = 'gone', location_id = NULL WHERE id = u.id RETURNING * INTO u;
  ELSIF NEW.kind = 'condition_changed' THEN
    IF NEW.condition IS NULL THEN
      RAISE EXCEPTION 'unit %: a condition change names the condition', NEW.serial_no USING ERRCODE = 'RA008';
    END IF;
    UPDATE radcore.units SET condition = NEW.condition WHERE id = u.id RETURNING * INTO u;
  ELSIF NEW.kind = 'chassis_recorded' THEN
    IF NEW.chassis_no IS NULL THEN
      RAISE EXCEPTION 'unit %: recording a chassis number names it', NEW.serial_no USING ERRCODE = 'RA008';
    END IF;
    UPDATE radcore.units SET chassis_no = NEW.chassis_no WHERE id = u.id RETURNING * INTO u;
  END IF;
  NEW.unit_id := u.id;
  NEW.location_id := dest;
  RETURN NEW;
END $$;
