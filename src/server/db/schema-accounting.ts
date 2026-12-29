import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

import { adminUsers } from "./schema-core";

const createdAt = timestamp("created_at", { withTimezone: true, mode: "date" })
  .defaultNow()
  .notNull();

// Chart of accounts. System accounts carry a stable key the posting rules use; the owner adds expense categories.
export const accountingAccounts = pgTable(
  "accounting_accounts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    code: varchar("code", { length: 10 }).notNull().unique(),
    systemKey: varchar("system_key", { length: 40 }).unique(),
    nameAr: varchar("name_ar", { length: 80 }).notNull(),
    type: varchar("type", { length: 12 }).notNull(),
    active: boolean("active").default(true).notNull(),
    createdAt,
  },
  (table) => [
    check(
      "accounting_accounts_type",
      sql`${table.type} in ('asset', 'liability', 'equity', 'revenue', 'expense')`,
    ),
    check(
      "accounting_accounts_name_not_blank",
      sql`char_length(btrim(${table.nameAr})) >= 2`,
    ),
  ],
);

// Append-only, balanced journal. One entry per source document: (source_type, source_id) is unique.
export const journalEntries = pgTable(
  "journal_entries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    entryNo: bigserial("entry_no", { mode: "number" }).notNull().unique(),
    entryDate: date("entry_date", { mode: "string" }).notNull(),
    sourceType: varchar("source_type", { length: 30 }).notNull(),
    sourceId: varchar("source_id", { length: 80 }).notNull(),
    description: varchar("description", { length: 240 }).notNull(),
    reversesEntryId: uuid("reverses_entry_id").references(
      (): AnyPgColumn => journalEntries.id,
      { onDelete: "restrict" },
    ),
    createdBy: uuid("created_by").references(() => adminUsers.id, {
      onDelete: "restrict",
    }),
    createdAt,
  },
  (table) => [
    uniqueIndex("journal_entries_source_unique").on(
      table.sourceType,
      table.sourceId,
    ),
    index("journal_entries_date_idx").on(table.entryDate),
    index("journal_entries_reverses_idx").on(table.reversesEntryId),
    index("journal_entries_created_by_idx").on(table.createdBy),
  ],
);

export const journalLines = pgTable(
  "journal_lines",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    entryId: uuid("entry_id")
      .notNull()
      .references(() => journalEntries.id, { onDelete: "restrict" }),
    lineNo: smallint("line_no").notNull(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accountingAccounts.id, { onDelete: "restrict" }),
    debitAgorot: integer("debit_agorot").default(0).notNull(),
    creditAgorot: integer("credit_agorot").default(0).notNull(),
    partyType: varchar("party_type", { length: 10 }),
    partyId: uuid("party_id"),
    memo: varchar("memo", { length: 160 }),
  },
  (table) => [
    uniqueIndex("journal_lines_entry_line_unique").on(
      table.entryId,
      table.lineNo,
    ),
    index("journal_lines_account_idx").on(table.accountId),
    index("journal_lines_party_idx").on(table.partyType, table.partyId),
    check(
      "journal_lines_one_side",
      sql`(${table.debitAgorot} > 0 AND ${table.creditAgorot} = 0) OR (${table.creditAgorot} > 0 AND ${table.debitAgorot} = 0)`,
    ),
    check(
      "journal_lines_party",
      sql`(${table.partyType} IS NULL AND ${table.partyId} IS NULL) OR (${table.partyType} in ('customer', 'supplier') AND ${table.partyId} IS NOT NULL)`,
    ),
  ],
);

// Single row (id = 1): the lock date and the optional VAT setting.
export const accountingSettings = pgTable(
  "accounting_settings",
  {
    id: smallint("id").primaryKey(),
    lockDate: date("lock_date", { mode: "string" }),
    vatEnabled: boolean("vat_enabled").default(false).notNull(),
    vatRateBasisPoints: integer("vat_rate_basis_points")
      .default(1600)
      .notNull(),
    vatFrom: date("vat_from", { mode: "string" }),
    updatedBy: uuid("updated_by").references(() => adminUsers.id, {
      onDelete: "restrict",
    }),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("accounting_settings_updated_by_idx").on(table.updatedBy),
    check("accounting_settings_single_row", sql`${table.id} = 1`),
    check(
      "accounting_settings_vat_rate",
      sql`${table.vatRateBasisPoints} BETWEEN 0 AND 5000`,
    ),
    check(
      "accounting_settings_vat_from",
      sql`NOT ${table.vatEnabled} OR ${table.vatFrom} IS NOT NULL`,
    ),
  ],
);

// Append-only log of year closes, reopens and lock changes.
export const accountingPeriodEvents = pgTable(
  "accounting_period_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    action: varchar("action", { length: 12 }).notNull(),
    fiscalYear: integer("fiscal_year").notNull(),
    entryId: uuid("entry_id").references(() => journalEntries.id, {
      onDelete: "restrict",
    }),
    lockDateBefore: date("lock_date_before", { mode: "string" }),
    lockDateAfter: date("lock_date_after", { mode: "string" }),
    details: jsonb("details").$type<Record<string, unknown>>(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => adminUsers.id, { onDelete: "restrict" }),
    createdAt,
  },
  (table) => [
    index("accounting_period_events_year_idx").on(
      table.fiscalYear,
      table.createdAt,
    ),
    index("accounting_period_events_entry_idx").on(table.entryId),
    index("accounting_period_events_created_by_idx").on(table.createdBy),
    check(
      "accounting_period_events_action",
      sql`${table.action} in ('close', 'reopen')`,
    ),
  ],
);
