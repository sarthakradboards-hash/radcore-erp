CREATE TABLE "radcore"."message_optouts" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"phone" text PRIMARY KEY NOT NULL,
	"opted_out_at" timestamp with time zone,
	CONSTRAINT "ck_message_optouts_phone" CHECK ("radcore"."message_optouts"."phone" ~ '^\+[1-9][0-9]{6,14}$')
);

--> statement-breakpoint
-- RAD-198: audited (who asked to stop, and when), and never deleted: START clears the date, the row stays.
SELECT radcore.audit_attach('message_optouts', keep => array['opted_out_at']);
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON radcore.message_optouts FROM radcore_app;
