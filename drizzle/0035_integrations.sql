-- «الربط» (Integrations): outside channels the owner connects with one tap.
-- New tables plus additive changes to shop_conversations so one inbox can hold WhatsApp,
-- Instagram, Messenger and email conversations. Every statement is safe to run again.
CREATE TABLE IF NOT EXISTS "integration_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connector_id" varchar(24) NOT NULL,
	"status" varchar(16) DEFAULT 'connected' NOT NULL,
	"account_label" varchar(160),
	"external_account_id" varchar(160),
	"secrets_sealed" text,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"is_fake" boolean DEFAULT false NOT NULL,
	"connected_by" uuid,
	"connected_at" timestamp with time zone,
	"last_sync_at" timestamp with time zone,
	"last_error" varchar(80),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integration_connections_connector_id_unique" UNIQUE("connector_id"),
	CONSTRAINT "integration_connections_status" CHECK ("integration_connections"."status" IN ('connected', 'disconnected', 'error'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "integration_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connector_id" varchar(24) NOT NULL,
	"external_id" varchar(200) NOT NULL,
	"sender_key" varchar(320) NOT NULL,
	"kind" varchar(12),
	"kind_source" varchar(8),
	"status" varchar(12) DEFAULT 'received' NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"extraction_job_id" uuid,
	"conversation_id" uuid,
	"order_id" uuid,
	"error" varchar(80),
	"received_at" timestamp with time zone NOT NULL,
	"processed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integration_events_status" CHECK ("integration_events"."status" IN ('received', 'processing', 'done', 'failed', 'ignored')),
	CONSTRAINT "integration_events_kind" CHECK ("integration_events"."kind" IS NULL OR "integration_events"."kind" IN ('invoice', 'order', 'question', 'other'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "integration_events_external_idx" ON "integration_events" USING btree ("connector_id","external_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "integration_events_status_idx" ON "integration_events" USING btree ("status","received_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "integration_events_sender_idx" ON "integration_events" USING btree ("connector_id","sender_key","kind");--> statement-breakpoint
ALTER TABLE "integration_connections" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "integration_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "shop_conversations" ADD COLUMN IF NOT EXISTS "channel" varchar(16) DEFAULT 'whatsapp' NOT NULL;--> statement-breakpoint
ALTER TABLE "shop_conversations" ADD COLUMN IF NOT EXISTS "channel_user_id" varchar(320);--> statement-breakpoint
ALTER TABLE "shop_conversations" ADD COLUMN IF NOT EXISTS "contact_label" varchar(160);--> statement-breakpoint
ALTER TABLE "shop_conversations" ALTER COLUMN "customer_e164" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "shop_conversations" DROP CONSTRAINT IF EXISTS "shop_conversations_e164_format";--> statement-breakpoint
ALTER TABLE "shop_conversations" ADD CONSTRAINT "shop_conversations_e164_format" CHECK ("shop_conversations"."customer_e164" IS NULL OR "shop_conversations"."customer_e164" ~ '^\+[1-9][0-9]{7,14}$' OR "shop_conversations"."is_test");--> statement-breakpoint
ALTER TABLE "shop_conversations" DROP CONSTRAINT IF EXISTS "shop_conversations_channel_key";--> statement-breakpoint
ALTER TABLE "shop_conversations" ADD CONSTRAINT "shop_conversations_channel_key" CHECK (("shop_conversations"."channel" = 'whatsapp' AND "shop_conversations"."customer_e164" IS NOT NULL) OR ("shop_conversations"."channel" IN ('instagram', 'messenger', 'email') AND "shop_conversations"."channel_user_id" IS NOT NULL));--> statement-breakpoint
DROP INDEX IF EXISTS "shop_conversations_customer_e164_idx";--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "shop_conversations_customer_e164_idx" ON "shop_conversations" USING btree ("customer_e164") WHERE "shop_conversations"."channel" = 'whatsapp';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "shop_conversations_channel_user_idx" ON "shop_conversations" USING btree ("channel","channel_user_id") WHERE "shop_conversations"."channel_user_id" IS NOT NULL;
