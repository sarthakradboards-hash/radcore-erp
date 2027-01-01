CREATE TABLE "radcore"."agents" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"party_id" uuid PRIMARY KEY NOT NULL,
	"basis" text NOT NULL,
	"figure" numeric(18, 2) NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "ck_agents_figure" CHECK ("radcore"."agents"."figure" >= 0 and "radcore"."agents"."figure" <> 'NaN'),
	CONSTRAINT "ck_agents_basis" CHECK ("radcore"."agents"."basis" in ('percent', 'fixed')),
	CONSTRAINT "ck_agents_figure_range" CHECK ("radcore"."agents"."figure" > 0 and ("radcore"."agents"."basis" <> 'percent' or "radcore"."agents"."figure" <= 100))
);
--> statement-breakpoint
ALTER TABLE "radcore"."agents" ADD CONSTRAINT "agents_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "radcore"."parties"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
INSERT INTO radcore.role_grants (role, permission, scope)
SELECT r, p, 'all' FROM unnest(ARRAY['admin', 'owner', 'accounts']) r, unnest(ARRAY['agents:read', 'agents:write']) p
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope)
SELECT r, p, 'all' FROM unnest(ARRAY['admin', 'owner', 'accounts']) r, unnest(ARRAY['agents:read', 'agents:write']) p
ON CONFLICT DO NOTHING;
--> statement-breakpoint
SELECT radcore.audit_attach('agents', keep => array['party_id', 'basis', 'active'], redact => array['figure']);
--> statement-breakpoint
-- An agent is switched off, never deleted.
REVOKE DELETE, TRUNCATE ON radcore.agents FROM radcore_app;
