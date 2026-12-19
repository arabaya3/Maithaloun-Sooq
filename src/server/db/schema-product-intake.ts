import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

import { adminUsers, products } from "./schema-core";

const at = (name: string) =>
  timestamp(name, { withTimezone: true, mode: "date" });
const timestamps = {
  createdAt: at("created_at").defaultNow().notNull(),
  updatedAt: at("updated_at").defaultNow().notNull(),
};

/** «أضف منتجات بالصور»: one photo session; its products are drafts until the owner publishes them. */
export const productIntakeBatches = pgTable(
  "product_intake_batches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    createdBy: uuid("created_by").references(() => adminUsers.id, {
      onDelete: "set null",
    }),
    status: varchar("status", { length: 20 }).default("open").notNull(),
    ...timestamps,
  },
  (table) => [
    check(
      "product_intake_batches_status",
      sql`${table.status} in ('open', 'published')`,
    ),
    index("product_intake_batches_created_by_idx").on(table.createdBy),
  ],
);

/**
 * One future product of a batch. Every step (photos, reading, price research, the owner's edits) is
 * saved here as it finishes, so one failed photo never loses the others. published_product_id is
 * unique: a product is created at most once per item, however often publishing is retried.
 */
export const productIntakeItems = pgTable(
  "product_intake_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    batchId: uuid("batch_id")
      .notNull()
      .references(() => productIntakeBatches.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    status: varchar("status", { length: 20 }).default("processing").notNull(),
    photos: jsonb("photos").$type<unknown[]>().default([]).notNull(),
    suggestions: jsonb("suggestions").$type<Record<string, unknown>>(),
    values: jsonb("values")
      .$type<Record<string, unknown>>()
      .default({})
      .notNull(),
    duplicates: jsonb("duplicates").$type<unknown[]>().default([]).notNull(),
    market: jsonb("market").$type<Record<string, unknown>>(),
    costAgorot: integer("cost_agorot"),
    sellPriceAgorot: integer("sell_price_agorot"),
    stockQuantity: integer("stock_quantity"),
    error: varchar("error", { length: 300 }),
    publishedProductId: varchar("published_product_id", { length: 80 })
      .unique()
      .references(() => products.domainId, {
        onDelete: "set null",
        onUpdate: "cascade",
      }),
    publishedAt: at("published_at"),
    ...timestamps,
  },
  (table) => [
    index("product_intake_items_batch_idx").on(table.batchId, table.position),
    check(
      "product_intake_items_status",
      sql`${table.status} in ('processing', 'ready', 'failed', 'published')`,
    ),
    check(
      "product_intake_items_cost",
      sql`${table.costAgorot} is null or ${table.costAgorot} > 0`,
    ),
    check(
      "product_intake_items_price",
      sql`${table.sellPriceAgorot} is null or ${table.sellPriceAgorot} > 0`,
    ),
    check(
      "product_intake_items_stock",
      sql`${table.stockQuantity} is null or (${table.stockQuantity} >= 0 and ${table.stockQuantity} <= 999999)`,
    ),
  ],
);

/** A market price found by web search for an intake item, with where and when it was seen. */
export const productMarketEvidence = pgTable(
  "product_market_evidence",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => productIntakeItems.id, { onDelete: "cascade" }),
    scope: varchar("scope", { length: 20 }).notNull(),
    storeName: varchar("store_name", { length: 120 }),
    sourceUrl: varchar("source_url", { length: 500 }).notNull(),
    priceAgorot: integer("price_agorot").notNull(),
    sizeLabel: varchar("size_label", { length: 80 }),
    packCount: integer("pack_count"),
    isOffer: boolean("is_offer").default(false).notNull(),
    deliveryFeeAgorot: integer("delivery_fee_agorot"),
    checkedOn: date("checked_on", { mode: "string" }).notNull(),
    comparable: boolean("comparable").notNull(),
    exclusionReason: varchar("exclusion_reason", { length: 40 }),
    createdAt: at("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("product_market_evidence_item_idx").on(table.itemId),
    check(
      "product_market_evidence_scope",
      sql`${table.scope} in ('jenin', 'west_bank', 'palestine', 'region')`,
    ),
    check("product_market_evidence_price", sql`${table.priceAgorot} > 0`),
  ],
);
