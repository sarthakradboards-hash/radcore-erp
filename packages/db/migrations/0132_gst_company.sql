CREATE VIEW "radcore"."gst_company" AS (select gstin from radcore.company);--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON radcore.gst_company FROM radcore_app;
