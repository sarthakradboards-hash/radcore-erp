CREATE TABLE "radcore"."push_subscriptions" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	CONSTRAINT "ck_push_subscriptions_endpoint" CHECK ("radcore"."push_subscriptions"."endpoint" ~ '^https://[^/]+/' and char_length("radcore"."push_subscriptions"."endpoint") <= 2000),
	CONSTRAINT "ck_push_subscriptions_keys" CHECK ("radcore"."push_subscriptions"."p256dh" ~ '^[A-Za-z0-9_-]{87}$' and "radcore"."push_subscriptions"."auth" ~ '^[A-Za-z0-9_-]{22}$')
);
--> statement-breakpoint
ALTER TABLE "radcore"."push_subscriptions" ADD CONSTRAINT "push_subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "radcore"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_push_subscriptions_endpoint" ON "radcore"."push_subscriptions" USING btree ("endpoint");--> statement-breakpoint
CREATE INDEX "ix_push_subscriptions_user" ON "radcore"."push_subscriptions" USING btree ("user_id");
--> statement-breakpoint
-- RAD-182: audited, but never the device's address or keys (redact): who turned alerts on and off is the trail.
SELECT radcore.audit_attach('push_subscriptions', keep => array['user_id'], redact => array['endpoint', 'p256dh', 'auth']);
