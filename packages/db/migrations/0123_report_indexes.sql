-- RAD-160 (ADR-009 §13): the ledgers' and the day book's keyset pages, and the aggregate before a ledger page, each one
-- index range. The day book's entry index gains its tie-break.
DROP INDEX "radcore"."ix_journal_entries_business_date";--> statement-breakpoint
CREATE INDEX "ix_journal_lines_account_date" ON "radcore"."journal_lines" USING btree ("account_id","business_date","id");--> statement-breakpoint
CREATE INDEX "ix_journal_lines_party_date" ON "radcore"."journal_lines" USING btree ("party_id","business_date","id") WHERE "radcore"."journal_lines"."party_id" is not null;--> statement-breakpoint
CREATE INDEX "ix_journal_entries_business_date" ON "radcore"."journal_entries" USING btree ("business_date","id");