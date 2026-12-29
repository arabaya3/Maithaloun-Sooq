-- Accounting («المحاسبة»): new tables only; nothing existing is changed.
-- Journal entries and lines are append-only and every entry must balance (checked at commit).
CREATE TABLE "accounting_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" varchar(10) NOT NULL,
	"system_key" varchar(40),
	"name_ar" varchar(80) NOT NULL,
	"type" varchar(12) NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounting_accounts_code_unique" UNIQUE("code"),
	CONSTRAINT "accounting_accounts_system_key_unique" UNIQUE("system_key"),
	CONSTRAINT "accounting_accounts_type" CHECK ("accounting_accounts"."type" in ('asset', 'liability', 'equity', 'revenue', 'expense')),
	CONSTRAINT "accounting_accounts_name_not_blank" CHECK (char_length(btrim("accounting_accounts"."name_ar")) >= 2)
);
--> statement-breakpoint
CREATE TABLE "accounting_period_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"action" varchar(12) NOT NULL,
	"fiscal_year" integer NOT NULL,
	"entry_id" uuid,
	"lock_date_before" date,
	"lock_date_after" date,
	"details" jsonb,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounting_period_events_action" CHECK ("accounting_period_events"."action" in ('close', 'reopen'))
);
--> statement-breakpoint
CREATE TABLE "accounting_settings" (
	"id" smallint PRIMARY KEY NOT NULL,
	"lock_date" date,
	"vat_enabled" boolean DEFAULT false NOT NULL,
	"vat_rate_basis_points" integer DEFAULT 1600 NOT NULL,
	"vat_from" date,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounting_settings_single_row" CHECK ("accounting_settings"."id" = 1),
	CONSTRAINT "accounting_settings_vat_rate" CHECK ("accounting_settings"."vat_rate_basis_points" BETWEEN 0 AND 5000),
	CONSTRAINT "accounting_settings_vat_from" CHECK (NOT "accounting_settings"."vat_enabled" OR "accounting_settings"."vat_from" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "journal_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entry_no" bigserial NOT NULL,
	"entry_date" date NOT NULL,
	"source_type" varchar(30) NOT NULL,
	"source_id" varchar(80) NOT NULL,
	"description" varchar(240) NOT NULL,
	"reverses_entry_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "journal_entries_entry_no_unique" UNIQUE("entry_no")
);
--> statement-breakpoint
CREATE TABLE "journal_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entry_id" uuid NOT NULL,
	"line_no" smallint NOT NULL,
	"account_id" uuid NOT NULL,
	"debit_agorot" integer DEFAULT 0 NOT NULL,
	"credit_agorot" integer DEFAULT 0 NOT NULL,
	"party_type" varchar(10),
	"party_id" uuid,
	"memo" varchar(160),
	CONSTRAINT "journal_lines_one_side" CHECK (("journal_lines"."debit_agorot" > 0 AND "journal_lines"."credit_agorot" = 0) OR ("journal_lines"."credit_agorot" > 0 AND "journal_lines"."debit_agorot" = 0)),
	CONSTRAINT "journal_lines_party" CHECK (("journal_lines"."party_type" IS NULL AND "journal_lines"."party_id" IS NULL) OR ("journal_lines"."party_type" in ('customer', 'supplier') AND "journal_lines"."party_id" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "accounting_period_events" ADD CONSTRAINT "accounting_period_events_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounting_period_events" ADD CONSTRAINT "accounting_period_events_created_by_admin_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."admin_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounting_settings" ADD CONSTRAINT "accounting_settings_updated_by_admin_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."admin_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_reverses_entry_id_journal_entries_id_fk" FOREIGN KEY ("reverses_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_created_by_admin_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."admin_users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_account_id_accounting_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounting_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accounting_period_events_year_idx" ON "accounting_period_events" USING btree ("fiscal_year","created_at");--> statement-breakpoint
CREATE INDEX "accounting_period_events_entry_idx" ON "accounting_period_events" USING btree ("entry_id");--> statement-breakpoint
CREATE INDEX "accounting_period_events_created_by_idx" ON "accounting_period_events" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "accounting_settings_updated_by_idx" ON "accounting_settings" USING btree ("updated_by");--> statement-breakpoint
CREATE UNIQUE INDEX "journal_entries_source_unique" ON "journal_entries" USING btree ("source_type","source_id");--> statement-breakpoint
CREATE INDEX "journal_entries_date_idx" ON "journal_entries" USING btree ("entry_date");--> statement-breakpoint
CREATE INDEX "journal_entries_reverses_idx" ON "journal_entries" USING btree ("reverses_entry_id");--> statement-breakpoint
CREATE INDEX "journal_entries_created_by_idx" ON "journal_entries" USING btree ("created_by");--> statement-breakpoint
CREATE UNIQUE INDEX "journal_lines_entry_line_unique" ON "journal_lines" USING btree ("entry_id","line_no");--> statement-breakpoint
CREATE INDEX "journal_lines_account_idx" ON "journal_lines" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "journal_lines_party_idx" ON "journal_lines" USING btree ("party_type","party_id");--> statement-breakpoint
ALTER TABLE "accounting_accounts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "accounting_period_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "accounting_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "journal_entries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "journal_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TRIGGER journal_entries_append_only
  BEFORE UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION reject_append_only_mutation();--> statement-breakpoint
CREATE TRIGGER journal_lines_append_only
  BEFORE UPDATE OR DELETE ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION reject_append_only_mutation();--> statement-breakpoint
CREATE TRIGGER accounting_period_events_append_only
  BEFORE UPDATE OR DELETE ON accounting_period_events
  FOR EACH ROW EXECUTE FUNCTION reject_append_only_mutation();--> statement-breakpoint
CREATE OR REPLACE FUNCTION assert_journal_entry_balanced() RETURNS trigger AS $$
DECLARE
  -- Lines carry entry_id; an entry row is its own target.
  target uuid := coalesce((to_jsonb(NEW) ->> 'entry_id')::uuid, NEW.id);
  line_count integer;
  debit_total bigint;
  credit_total bigint;
BEGIN
  SELECT count(*), coalesce(sum(debit_agorot), 0), coalesce(sum(credit_agorot), 0)
    INTO line_count, debit_total, credit_total
    FROM journal_lines WHERE entry_id = target;
  IF line_count < 2 OR debit_total <> credit_total THEN
    RAISE EXCEPTION 'journal entry % is not balanced (lines %, debit %, credit %)',
      target, line_count, debit_total, credit_total;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql SET search_path = public;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_entries_balanced
  AFTER INSERT ON journal_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_journal_entry_balanced();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_lines_balanced
  AFTER INSERT ON journal_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_journal_entry_balanced();--> statement-breakpoint
CREATE OR REPLACE FUNCTION reject_journal_entry_in_locked_period() RETURNS trigger AS $$
DECLARE
  locked date;
BEGIN
  SELECT lock_date INTO locked FROM accounting_settings WHERE id = 1;
  IF locked IS NOT NULL AND NEW.entry_date <= locked THEN
    RAISE EXCEPTION 'accounting period is locked up to %', locked;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public;--> statement-breakpoint
CREATE TRIGGER journal_entries_period_lock
  BEFORE INSERT ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION reject_journal_entry_in_locked_period();--> statement-breakpoint
INSERT INTO "accounting_settings" ("id") VALUES (1) ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "accounting_accounts" ("code", "system_key", "name_ar", "type") VALUES
  ('1000', 'cash', 'الصندوق', 'asset'),
  ('1010', 'bank', 'البنك', 'asset'),
  ('1100', 'receivables', 'ذمم الزبائن', 'asset'),
  ('1200', 'inventory', 'المخزون', 'asset'),
  ('1300', 'vat_input', 'ضريبة المشتريات', 'asset'),
  ('2000', 'payables', 'ذمم الموردين', 'liability'),
  ('2100', 'vat_output', 'ضريبة المبيعات المستحقة', 'liability'),
  ('3000', 'owner_capital', 'رأس مال المالك', 'equity'),
  ('3100', 'owner_drawings', 'مسحوبات المالك', 'equity'),
  ('3200', 'retained_earnings', 'الأرباح المحتجزة', 'equity'),
  ('3300', 'opening_balances', 'أرصدة افتتاحية وتسويات', 'equity'),
  ('4000', 'sales', 'المبيعات', 'revenue'),
  ('4010', 'sales_returns', 'مرتجعات المبيعات', 'revenue'),
  ('4020', 'sales_discounts', 'خصومات المبيعات', 'revenue'),
  ('4100', 'delivery_income', 'إيراد التوصيل', 'revenue'),
  ('4200', 'other_income', 'إيرادات أخرى', 'revenue'),
  ('5000', 'cogs', 'تكلفة البضاعة المباعة', 'expense'),
  ('5100', 'shrinkage', 'فروقات الجرد', 'expense'),
  ('5110', 'damage', 'تالف ومنتهي الصلاحية', 'expense'),
  ('5120', 'purchase_variance', 'فروقات المشتريات', 'expense'),
  ('6000', 'rent', 'إيجار', 'expense'),
  ('6010', 'utilities', 'كهرباء وماء', 'expense'),
  ('6020', 'transport', 'مواصلات ونقل', 'expense'),
  ('6030', 'salaries', 'رواتب وأجور', 'expense'),
  ('6040', 'telecom', 'اتصالات وإنترنت', 'expense'),
  ('6090', 'other_expense', 'مصاريف أخرى', 'expense')
ON CONFLICT DO NOTHING;
