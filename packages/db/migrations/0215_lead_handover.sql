ALTER TABLE "radcore"."lead_activities" DROP CONSTRAINT "ck_lead_activities_kind";--> statement-breakpoint
ALTER TABLE "radcore"."lead_activities" ADD COLUMN "subject" text;--> statement-breakpoint
ALTER TABLE "radcore"."lead_activities" ADD CONSTRAINT "ck_lead_activities_subject" CHECK (char_length("radcore"."lead_activities"."subject") <= 200);--> statement-breakpoint
ALTER TABLE "radcore"."lead_activities" ADD CONSTRAINT "ck_lead_activities_kind" CHECK ("radcore"."lead_activities"."kind" in ('follow_up', 'quick_reply', 'stage', 'owner'));--> statement-breakpoint
-- The new owner's name stays out of the audit log; the lead's own row there keeps owner and lost_reason_id as ids.
SELECT radcore.audit_attach('lead_activities', keep => array['lead_id', 'kind', 'stage', 'note'], redact => array['subject']);
