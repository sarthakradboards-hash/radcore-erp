CREATE TABLE "radcore"."opening_balance_accounts" (
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text DEFAULT nullif(current_setting('app.principal', true), '') NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"opening_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"account_id" uuid NOT NULL,
	"debit" numeric(18, 2) NOT NULL,
	"credit" numeric(18, 2) NOT NULL,
	CONSTRAINT "ck_opening_balance_accounts_debit" CHECK ("radcore"."opening_balance_accounts"."debit" >= 0 and "radcore"."opening_balance_accounts"."debit" <> 'NaN'),
	CONSTRAINT "ck_opening_balance_accounts_credit" CHECK ("radcore"."opening_balance_accounts"."credit" >= 0 and "radcore"."opening_balance_accounts"."credit" <> 'NaN'),
	CONSTRAINT "ck_opening_balance_accounts_line_no" CHECK ("radcore"."opening_balance_accounts"."line_no" > 0),
	CONSTRAINT "ck_opening_balance_accounts_side" CHECK (("radcore"."opening_balance_accounts"."debit" > 0) <> ("radcore"."opening_balance_accounts"."credit" > 0))
);
--> statement-breakpoint
ALTER TABLE "radcore"."opening_balance_accounts" ADD CONSTRAINT "opening_balance_accounts_opening_id_opening_balances_id_fk" FOREIGN KEY ("opening_id") REFERENCES "radcore"."opening_balances"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "radcore"."opening_balance_accounts" ADD CONSTRAINT "opening_balance_accounts_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "radcore"."accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_opening_balance_accounts_line" ON "radcore"."opening_balance_accounts" USING btree ("opening_id","line_no");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_opening_balance_accounts_account" ON "radcore"."opening_balance_accounts" USING btree ("opening_id","account_id");--> statement-breakpoint
CREATE INDEX "ix_opening_balance_accounts_account" ON "radcore"."opening_balance_accounts" USING btree ("account_id");--> statement-breakpoint
-- RAD-162 (M5-16; ADR-009 §14 step 4): an account-balances document's lines, its parts as opening stock's are: they
-- change only while it's a draft, and are audited in full.
CREATE TRIGGER guard_document_line BEFORE INSERT OR UPDATE OR DELETE ON radcore.opening_balance_accounts
  FOR EACH ROW EXECUTE FUNCTION radcore.guard_document_line('opening_balances', 'opening_id', 'draft');
--> statement-breakpoint
SELECT radcore.audit_attach('opening_balance_accounts', keep => array['opening_id', 'line_no', 'account_id', 'debit', 'credit'],
  owner => 'opening_id', owner_table => 'opening_balances');
--> statement-breakpoint
REVOKE TRUNCATE ON radcore.opening_balance_accounts FROM radcore_app;
