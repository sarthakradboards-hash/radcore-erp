CREATE TABLE "radcore"."product_types" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"name_key" text GENERATED ALWAYS AS (lower(btrim(regexp_replace(name, '[[:space:]]+', ' ', 'g')))) STORED NOT NULL,
	CONSTRAINT "ck_product_types_name" CHECK (char_length("radcore"."product_types"."name") <= 80)
);
--> statement-breakpoint
CREATE TABLE "radcore"."service_models" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"item_id" uuid PRIMARY KEY NOT NULL,
	"product_type_id" uuid,
	"warranty_months" smallint DEFAULT 0 NOT NULL,
	CONSTRAINT "ck_service_models_warranty_months" CHECK ("radcore"."service_models"."warranty_months" between 0 and 120)
);
--> statement-breakpoint
CREATE TABLE "radcore"."checklist_items" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"product_type_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"text" text NOT NULL,
	CONSTRAINT "checklist_items_product_type_id_position_pk" PRIMARY KEY("product_type_id","position"),
	CONSTRAINT "ck_checklist_items_text" CHECK (char_length("radcore"."checklist_items"."text") <= 60),
	CONSTRAINT "ck_checklist_items_position" CHECK ("radcore"."checklist_items"."position" between 1 and 40)
);
--> statement-breakpoint
CREATE TABLE "radcore"."service_part_fits" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"part_id" uuid NOT NULL,
	"model_id" uuid NOT NULL,
	CONSTRAINT "service_part_fits_part_id_model_id_pk" PRIMARY KEY("part_id","model_id")
);
--> statement-breakpoint
CREATE TABLE "radcore"."service_parts" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"item_id" uuid PRIMARY KEY NOT NULL,
	"product_type_id" uuid NOT NULL,
	"warranty_months" smallint DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "ck_service_parts_warranty_months" CHECK ("radcore"."service_parts"."warranty_months" between 0 and 120)
);
--> statement-breakpoint
ALTER TABLE "radcore"."service_models" ADD CONSTRAINT "service_models_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "radcore"."items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."service_models" ADD CONSTRAINT "service_models_product_type_id_product_types_id_fk" FOREIGN KEY ("product_type_id") REFERENCES "radcore"."product_types"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."checklist_items" ADD CONSTRAINT "checklist_items_product_type_id_product_types_id_fk" FOREIGN KEY ("product_type_id") REFERENCES "radcore"."product_types"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."service_part_fits" ADD CONSTRAINT "service_part_fits_part_id_service_parts_item_id_fk" FOREIGN KEY ("part_id") REFERENCES "radcore"."service_parts"("item_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."service_part_fits" ADD CONSTRAINT "service_part_fits_model_id_service_models_item_id_fk" FOREIGN KEY ("model_id") REFERENCES "radcore"."service_models"("item_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."service_parts" ADD CONSTRAINT "service_parts_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "radcore"."items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."service_parts" ADD CONSTRAINT "service_parts_product_type_id_product_types_id_fk" FOREIGN KEY ("product_type_id") REFERENCES "radcore"."product_types"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_product_types_name_key" ON "radcore"."product_types" USING btree ("name_key");--> statement-breakpoint
CREATE INDEX "ix_service_models_product_type" ON "radcore"."service_models" USING btree ("product_type_id");--> statement-breakpoint
CREATE INDEX "ix_service_part_fits_model" ON "radcore"."service_part_fits" USING btree ("model_id");--> statement-breakpoint
CREATE INDEX "ix_service_parts_product_type" ON "radcore"."service_parts" USING btree ("product_type_id");--> statement-breakpoint
-- RAD-190 (ADR-011 §6, §11): the workshop's catalog, audited like every table (ADR-005 §5).
SELECT radcore.audit_attach('service_parts', keep => array['product_type_id', 'warranty_months', 'active']);
--> statement-breakpoint
SELECT radcore.audit_attach('service_part_fits', keep => array['part_id'], owner => 'part_id', owner_table => 'service_parts');
--> statement-breakpoint
SELECT radcore.audit_attach('checklist_items', keep => array['text']);
--> statement-breakpoint
-- A part is switched off, never deleted; its fits and a type's checklist are rewritten whole.
REVOKE DELETE, TRUNCATE ON radcore.service_parts, radcore.product_types, radcore.service_models FROM radcore_app;
--> statement-breakpoint
REVOKE TRUNCATE ON radcore.service_part_fits, radcore.checklist_items FROM radcore_app;
--> statement-breakpoint
-- The setup tables W1's intake builds on, and jobs:setup (ADR-011 §5) for admin and the service head; W1 adds the other jobs:* keys.
SELECT radcore.audit_attach('product_types', keep => array['name', 'active', 'name_key']);
--> statement-breakpoint
SELECT radcore.audit_attach('service_models', keep => array['product_type_id', 'warranty_months']);
--> statement-breakpoint
INSERT INTO radcore.role_grants (role, permission, scope) SELECT r, 'jobs:setup', 'all' FROM unnest(array['admin', 'service_head']) AS r ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO radcore.role_templates (role, permission, scope) SELECT role, permission, scope FROM radcore.role_grants WHERE permission = 'jobs:setup' ON CONFLICT DO NOTHING;
