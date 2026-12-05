CREATE TABLE "radcore"."message_templates" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"language" text NOT NULL,
	"params" integer DEFAULT 0 NOT NULL,
	"approval" text DEFAULT 'pending' NOT NULL,
	CONSTRAINT "ck_message_templates_name" CHECK ("radcore"."message_templates"."name" ~ '^[a-z][a-z0-9_]{0,59}$'),
	CONSTRAINT "ck_message_templates_language" CHECK ("radcore"."message_templates"."language" ~ '^[a-z]{2}(_[A-Z]{2})?$'),
	CONSTRAINT "ck_message_templates_params" CHECK ("radcore"."message_templates"."params" between 0 and 10),
	CONSTRAINT "ck_message_templates_approval" CHECK ("radcore"."message_templates"."approval" in ('pending', 'approved', 'rejected'))
);
--> statement-breakpoint
CREATE TABLE "radcore"."outbound_messages" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"template_id" uuid NOT NULL,
	"phone" text NOT NULL,
	"params" text[] NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"provider_id" text,
	"error_code" text,
	"about_table" text,
	"about_id" uuid,
	"sending_at" timestamp with time zone,
	CONSTRAINT "ck_outbound_messages_phone" CHECK ("radcore"."outbound_messages"."phone" ~ '^\+[1-9][0-9]{6,14}$'),
	CONSTRAINT "ck_outbound_messages_status" CHECK ("radcore"."outbound_messages"."status" in ('queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'unknown')),
	CONSTRAINT "ck_outbound_messages_about" CHECK (("radcore"."outbound_messages"."about_table" is null) = ("radcore"."outbound_messages"."about_id" is null))
);
--> statement-breakpoint
ALTER TABLE "radcore"."outbound_messages" ADD CONSTRAINT "outbound_messages_template_id_message_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "radcore"."message_templates"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_message_templates_name_language" ON "radcore"."message_templates" USING btree ("name","language");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_outbound_messages_provider_id" ON "radcore"."outbound_messages" USING btree ("provider_id");--> statement-breakpoint
CREATE INDEX "ix_outbound_messages_template" ON "radcore"."outbound_messages" USING btree ("template_id");--> statement-breakpoint
CREATE INDEX "ix_outbound_messages_about" ON "radcore"."outbound_messages" USING btree ("about_table","about_id");--> statement-breakpoint
CREATE INDEX "ix_outbound_messages_created_by" ON "radcore"."outbound_messages" USING btree ("created_by","created_at");--> statement-breakpoint
CREATE INDEX "ix_outbound_messages_sending" ON "radcore"."outbound_messages" USING btree ("sending_at");
--> statement-breakpoint
-- RAD-202: both audited (a number and a message's parameters are redacted), and never deleted: a template that WhatsApp rejects
-- stays, and a message is the record of what was sent.
SELECT radcore.audit_attach('message_templates', keep => array['name', 'language', 'params', 'approval']);
--> statement-breakpoint
SELECT radcore.audit_attach('outbound_messages', keep => array['template_id', 'status', 'provider_id', 'error_code', 'about_table', 'about_id', 'sending_at'], redact => array['phone', 'params']);
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON radcore.message_templates, radcore.outbound_messages FROM radcore_app;
