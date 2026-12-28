ALTER TABLE "radcore"."tds_deductions" ADD COLUMN "deposited_before_cut_over" boolean DEFAULT false NOT NULL;--> statement-breakpoint
SELECT radcore.audit_attach('tds_deductions', keep => array['source_table', 'source_id', 'source_line_id', 'party_id', 'section_id',
  'financial_year', 'business_date', 'base', 'rate', 'no_pan_rate', 'amount', 'reverses_id', 'deposited_before_cut_over']);
