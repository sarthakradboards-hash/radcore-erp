CREATE VIEW "radcore"."gst_credit_carried" AS (select month, (snapshot #>> '{gstr3b,t61,carried,igst}')::numeric as igst, (snapshot #>> '{gstr3b,t61,carried,cgst}')::numeric as cgst,
    (snapshot #>> '{gstr3b,t61,carried,sgst}')::numeric as sgst, (snapshot #>> '{gstr3b,t61,carried,cess}')::numeric as cess
  from radcore.gst_filings where return = 'gstr3b' and undone_at is null and snapshot ? 'gstr3b');--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON radcore.gst_credit_carried FROM radcore_app;
