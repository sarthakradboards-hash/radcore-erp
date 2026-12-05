CREATE TABLE "radcore"."message_optouts" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"phone" text NOT NULL,
	"word_at" timestamp with time zone NOT NULL,
	"opted_out_at" timestamp with time zone,
	CONSTRAINT "ck_message_optouts_phone" CHECK ("radcore"."message_optouts"."phone" ~ '^\+[1-9][0-9]{6,14}$')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ux_message_optouts_phone" ON "radcore"."message_optouts" USING btree ("phone");
--> statement-breakpoint
-- RAD-198: audited (when, never the number), and never deleted: START clears the date, the row stays.
SELECT radcore.audit_attach('message_optouts', keep => array['word_at', 'opted_out_at'], redact => array['phone']);
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON radcore.message_optouts FROM radcore_app;
