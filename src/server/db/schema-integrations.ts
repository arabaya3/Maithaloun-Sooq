import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

const createdAt = timestamp("created_at", { withTimezone: true, mode: "date" })
  .notNull()
  .defaultNow();
const updatedAt = timestamp("updated_at", { withTimezone: true, mode: "date" })
  .notNull()
  .defaultNow();

/**
 * One row per connector («الربط»). Tokens and passwords live only in secrets_sealed, encrypted with
 * AES-256-GCM under INTEGRATIONS_ENCRYPTION_KEY; config holds non-secret ids (WABA, Page, mailbox).
 */
export const integrationConnections = pgTable(
  "integration_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    connectorId: varchar("connector_id", { length: 24 }).notNull().unique(),
    status: varchar("status", { length: 16 }).notNull().default("connected"),
    accountLabel: varchar("account_label", { length: 160 }),
    externalAccountId: varchar("external_account_id", { length: 160 }),
    secretsSealed: text("secrets_sealed"),
    config: jsonb("config")
      .$type<Record<string, string | number | boolean | null>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    isFake: boolean("is_fake").notNull().default(false),
    connectedBy: uuid("connected_by"),
    connectedAt: timestamp("connected_at", {
      withTimezone: true,
      mode: "date",
    }),
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true, mode: "date" }),
    lastError: varchar("last_error", { length: 80 }),
    createdAt,
    updatedAt,
  },
  (table) => [
    check(
      "integration_connections_status",
      sql`${table.status} IN ('connected', 'disconnected', 'error')`,
    ),
  ],
);

/**
 * Every inbound message from a connected channel, once. (connector_id, external_id) is unique, so a
 * redelivered webhook or a repeated mailbox poll never processes the same message twice. The payload
 * keeps the text and attachment references only until the message is processed.
 */
export const integrationEvents = pgTable(
  "integration_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    connectorId: varchar("connector_id", { length: 24 }).notNull(),
    externalId: varchar("external_id", { length: 200 }).notNull(),
    senderKey: varchar("sender_key", { length: 320 }).notNull(),
    kind: varchar("kind", { length: 12 }),
    kindSource: varchar("kind_source", { length: 8 }),
    status: varchar("status", { length: 12 }).notNull().default("received"),
    payload: jsonb("payload")
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    attempts: integer("attempts").notNull().default(0),
    extractionJobId: uuid("extraction_job_id"),
    conversationId: uuid("conversation_id"),
    orderId: uuid("order_id"),
    error: varchar("error", { length: 80 }),
    receivedAt: timestamp("received_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    processedAt: timestamp("processed_at", {
      withTimezone: true,
      mode: "date",
    }),
    createdAt,
  },
  (table) => [
    uniqueIndex("integration_events_external_idx").on(
      table.connectorId,
      table.externalId,
    ),
    index("integration_events_status_idx").on(table.status, table.receivedAt),
    index("integration_events_sender_idx").on(
      table.connectorId,
      table.senderKey,
      table.kind,
    ),
    check(
      "integration_events_status",
      sql`${table.status} IN ('received', 'processing', 'done', 'failed', 'ignored')`,
    ),
    check(
      "integration_events_kind",
      sql`${table.kind} IS NULL OR ${table.kind} IN ('invoice', 'order', 'question', 'other')`,
    ),
  ],
);
