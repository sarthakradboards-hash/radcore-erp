ALTER TABLE "radcore"."estimates" ADD COLUMN "answered_name" text;--> statement-breakpoint
ALTER TABLE "radcore"."estimates" ADD CONSTRAINT "ck_estimates_answered_name" CHECK (char_length("radcore"."estimates"."answered_name") <= 100);--> statement-breakpoint
SELECT radcore.audit_attach('estimates', keep => array['job_id', 'version', 'status', 'sent_at', 'answered_at', 'answered_how', 'decline_reason'], redact => array['hash', 'answered_name']);
