ALTER TABLE "radcore"."approvals" DROP CONSTRAINT "ck_approvals_decided";--> statement-breakpoint
ALTER TABLE "radcore"."approvals" ADD CONSTRAINT "ck_approvals_decided" CHECK (("radcore"."approvals"."status" = 'pending') = ("radcore"."approvals"."decided_at" is null)
    and ("radcore"."approvals"."status" in ('approved', 'rejected')) = ("radcore"."approvals"."decided_by" is not null));--> statement-breakpoint
-- D-041: whoever asked may decide only where they are the Owner; ck_approvals_decided refused it for everyone.
CREATE FUNCTION radcore.guard_approval_decider() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog, radcore, pg_temp AS $$
BEGIN
  -- Pay and closed books always take two people, the Owner included (alwaysTwo in the code).
  IF NEW.kind IN ('salary-change', 'bank-change', 'payroll-month', 'period-unlock', 'gst-filing-undo')
    OR NOT EXISTS (SELECT 1 FROM radcore.users WHERE 'user:' || id = NEW.requested_by AND role = 'owner') THEN
    RAISE EXCEPTION 'only the Owner decides their own request' USING ERRCODE = 'check_violation', CONSTRAINT = 'ck_approvals_decided';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER guard_approval_decider BEFORE INSERT OR UPDATE ON radcore.approvals
  FOR EACH ROW WHEN (NEW.decided_by = NEW.requested_by) EXECUTE FUNCTION radcore.guard_approval_decider();
