ALTER TABLE "radcore"."jobs" ADD COLUMN "counter_name" text;--> statement-breakpoint
ALTER TABLE "radcore"."jobs" ADD COLUMN "counter_phone" text;--> statement-breakpoint
ALTER TABLE "radcore"."jobs" ADD COLUMN "counter_email" text;--> statement-breakpoint
ALTER TABLE "radcore"."jobs" ADD COLUMN "counter_city" text;--> statement-breakpoint
ALTER TABLE "radcore"."jobs" ADD COLUMN "counter_pincode" text;--> statement-breakpoint
ALTER TABLE "radcore"."jobs" ADD CONSTRAINT "ck_jobs_counter_name" CHECK (char_length("radcore"."jobs"."counter_name") <= 200);--> statement-breakpoint
ALTER TABLE "radcore"."jobs" ADD CONSTRAINT "ck_jobs_counter_phone" CHECK (char_length("radcore"."jobs"."counter_phone") <= 10);--> statement-breakpoint
ALTER TABLE "radcore"."jobs" ADD CONSTRAINT "ck_jobs_counter_email" CHECK (char_length("radcore"."jobs"."counter_email") <= 254);--> statement-breakpoint
ALTER TABLE "radcore"."jobs" ADD CONSTRAINT "ck_jobs_counter_city" CHECK (char_length("radcore"."jobs"."counter_city") <= 100);--> statement-breakpoint
ALTER TABLE "radcore"."jobs" ADD CONSTRAINT "ck_jobs_counter_pincode" CHECK (char_length("radcore"."jobs"."counter_pincode") <= 6);