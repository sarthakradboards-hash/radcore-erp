ALTER TABLE "radcore"."estimates" ADD COLUMN "signature_file_id" uuid;--> statement-breakpoint
ALTER TABLE "radcore"."estimates" ADD CONSTRAINT "estimates_signature_file_id_files_id_fk" FOREIGN KEY ("signature_file_id") REFERENCES "radcore"."files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_estimates_signature_file" ON "radcore"."estimates" USING btree ("signature_file_id");
--> statement-breakpoint
SELECT radcore.audit_attach('estimates', keep => array['job_id', 'version', 'status', 'sent_at', 'answered_at', 'answered_how', 'decline_reason', 'signature_file_id'], redact => array['hash', 'answered_name']);
