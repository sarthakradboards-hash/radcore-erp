ALTER TABLE "radcore"."goods_receipts" ALTER COLUMN "rejects_location_id" DROP NOT NULL;--> statement-breakpoint
-- A receipt may be counted before anyone says where rejects would go, but goods are never rejected to nowhere: a receipt
-- that leaves draft with a rejected quantity and no rejects place is refused. Its lines are frozen from then on.
CREATE FUNCTION radcore.guard_receipt_rejects() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, radcore, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM radcore.goods_receipt_lines l WHERE l.receipt_id = NEW.id AND l.rejected > 0) THEN
    RAISE EXCEPTION 'goods receipt % rejects goods with no rejects place', NEW.id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_goods_receipts_rejects_place';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER guard_receipt_rejects BEFORE INSERT OR UPDATE ON radcore.goods_receipts
  FOR EACH ROW WHEN (NEW.status <> 'draft' AND NEW.rejects_location_id IS NULL) EXECUTE FUNCTION radcore.guard_receipt_rejects();
