CREATE TABLE "radcore"."gst_adjustments" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"month" date NOT NULL,
	"kind" text NOT NULL,
	"igst" numeric(18, 2) NOT NULL,
	"cgst" numeric(18, 2) NOT NULL,
	"sgst" numeric(18, 2) NOT NULL,
	"cess" numeric(18, 2) NOT NULL,
	"reason" text NOT NULL,
	CONSTRAINT "ck_gst_adjustments_igst" CHECK ("radcore"."gst_adjustments"."igst" >= 0 and "radcore"."gst_adjustments"."igst" <> 'NaN'),
	CONSTRAINT "ck_gst_adjustments_cgst" CHECK ("radcore"."gst_adjustments"."cgst" >= 0 and "radcore"."gst_adjustments"."cgst" <> 'NaN'),
	CONSTRAINT "ck_gst_adjustments_sgst" CHECK ("radcore"."gst_adjustments"."sgst" >= 0 and "radcore"."gst_adjustments"."sgst" <> 'NaN'),
	CONSTRAINT "ck_gst_adjustments_cess" CHECK ("radcore"."gst_adjustments"."cess" >= 0 and "radcore"."gst_adjustments"."cess" <> 'NaN'),
	CONSTRAINT "ck_gst_adjustments_reason" CHECK (char_length("radcore"."gst_adjustments"."reason") <= 500),
	CONSTRAINT "ck_gst_adjustments_kind" CHECK ("radcore"."gst_adjustments"."kind" in ('reversal', 'reclaim')),
	CONSTRAINT "ck_gst_adjustments_month" CHECK (extract(day from "radcore"."gst_adjustments"."month") = 1),
	CONSTRAINT "ck_gst_adjustments_some" CHECK ("radcore"."gst_adjustments"."igst" + "radcore"."gst_adjustments"."cgst" + "radcore"."gst_adjustments"."sgst" + "radcore"."gst_adjustments"."cess" > 0)
);
--> statement-breakpoint
CREATE INDEX "ix_gst_adjustments_month" ON "radcore"."gst_adjustments" USING btree ("month","created_at","id");--> statement-breakpoint
CREATE VIEW "radcore"."gst_month_adjustments" AS (select month, kind, igst, cgst, sgst, cess from radcore.gst_adjustments);--> statement-breakpoint
-- RAD-155 (ADR-010 §6): credit reversed on 4(B)(2), reclaimable on 4(D)(1); posted by the 3B's settlement.
INSERT INTO radcore.accounts (system_key, name, type, control_kind) VALUES ('itc_reversed', 'ITC Reversed (Reclaimable)', 'asset', 'gst');--> statement-breakpoint
-- An adjustment is entered and taken off while its month's 3B isn't filed, never changed in place.
REVOKE UPDATE, TRUNCATE ON radcore.gst_adjustments FROM radcore_app;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON radcore.gst_month_adjustments FROM radcore_app;--> statement-breakpoint
SELECT radcore.audit_attach('gst_adjustments', keep => array['month', 'kind', 'igst', 'cgst', 'sgst', 'cess', 'reason']);
