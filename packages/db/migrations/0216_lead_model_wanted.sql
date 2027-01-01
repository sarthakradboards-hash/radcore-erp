ALTER TABLE "radcore"."leads" ADD COLUMN "model_wanted" text;--> statement-breakpoint
ALTER TABLE "radcore"."leads" ADD CONSTRAINT "ck_leads_model_wanted" CHECK (char_length("radcore"."leads"."model_wanted") <= 120);--> statement-breakpoint
-- The model wanted is a staff field, kept in the audit as notes are (D-010).
SELECT radcore.audit_attach('leads', keep => array['party_id', 'name', 'owner', 'follow_up_on', 'last_enquiry_at', 'notes', 'model_wanted', 'stage',
  'lost_reason_id', 'value', 'score', 'plan_id', 'plan_step', 'follow_up_told_on'], redact => array['phone', 'email']);
