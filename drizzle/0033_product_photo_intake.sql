-- Photo product intake («أضف منتجات بالصور»): new tables only; nothing existing is changed.
-- Every statement is safe to run again.
CREATE TABLE IF NOT EXISTS "product_intake_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_by" uuid,
	"status" varchar(20) DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_intake_batches_status" CHECK ("product_intake_batches"."status" in ('open', 'published'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "product_intake_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"status" varchar(20) DEFAULT 'processing' NOT NULL,
	"photos" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"suggestions" jsonb,
	"values" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"duplicates" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"market" jsonb,
	"cost_agorot" integer,
	"sell_price_agorot" integer,
	"stock_quantity" integer,
	"error" varchar(300),
	"published_product_id" varchar(80),
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_intake_items_published_product_id_unique" UNIQUE("published_product_id"),
	CONSTRAINT "product_intake_items_status" CHECK ("product_intake_items"."status" in ('processing', 'ready', 'failed', 'published')),
	CONSTRAINT "product_intake_items_cost" CHECK ("product_intake_items"."cost_agorot" is null or "product_intake_items"."cost_agorot" > 0),
	CONSTRAINT "product_intake_items_price" CHECK ("product_intake_items"."sell_price_agorot" is null or "product_intake_items"."sell_price_agorot" > 0),
	CONSTRAINT "product_intake_items_stock" CHECK ("product_intake_items"."stock_quantity" is null or ("product_intake_items"."stock_quantity" >= 0 and "product_intake_items"."stock_quantity" <= 999999))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "product_market_evidence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" uuid NOT NULL,
	"scope" varchar(20) NOT NULL,
	"store_name" varchar(120),
	"source_url" varchar(500) NOT NULL,
	"price_agorot" integer NOT NULL,
	"size_label" varchar(80),
	"pack_count" integer,
	"is_offer" boolean DEFAULT false NOT NULL,
	"delivery_fee_agorot" integer,
	"checked_on" date NOT NULL,
	"comparable" boolean NOT NULL,
	"exclusion_reason" varchar(40),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_market_evidence_scope" CHECK ("product_market_evidence"."scope" in ('jenin', 'west_bank', 'palestine', 'region')),
	CONSTRAINT "product_market_evidence_price" CHECK ("product_market_evidence"."price_agorot" > 0)
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "product_intake_batches" ADD CONSTRAINT "product_intake_batches_created_by_admin_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."admin_users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "product_intake_items" ADD CONSTRAINT "product_intake_items_batch_id_product_intake_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."product_intake_batches"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "product_intake_items" ADD CONSTRAINT "product_intake_items_published_product_id_products_domain_id_fk" FOREIGN KEY ("published_product_id") REFERENCES "public"."products"("domain_id") ON DELETE set null ON UPDATE cascade;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "product_market_evidence" ADD CONSTRAINT "product_market_evidence_item_id_product_intake_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."product_intake_items"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "product_intake_batches_created_by_idx" ON "product_intake_batches" USING btree ("created_by");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "product_intake_items_batch_idx" ON "product_intake_items" USING btree ("batch_id","position");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "product_market_evidence_item_idx" ON "product_market_evidence" USING btree ("item_id");
--> statement-breakpoint
ALTER TABLE "product_intake_batches" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "product_intake_items" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "product_market_evidence" ENABLE ROW LEVEL SECURITY;
