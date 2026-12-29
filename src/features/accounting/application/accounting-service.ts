import { and, asc, eq, lte, sql } from "drizzle-orm";
import { z } from "zod";

import type { AdminActor } from "@/features/admin/domain/admin-actor";
import { assertPermission } from "@/features/admin/domain/permissions";
import type { Database } from "@/features/inventory/application/stock-ledger";
import type { StockMovementReason } from "@/features/inventory/domain/stock-constants";
import * as schema from "@/server/db/schema";
import { addDays, todayInStoreZone } from "@/shared/lib/store-time";

import {
  defaultAccounts,
  defaultExpenseKeys,
  nextCustomExpenseCode,
  type AccountType,
  type SystemAccountKey,
} from "../domain/accounts";
import {
  reverseEntry,
  type AccountRef,
  type JournalDraft,
  type PartyType,
  type SourceType,
} from "../domain/journal";
import {
  cashMoveKinds,
  postCashMove,
  postCustomerAdjustment,
  postCustomerPayment,
  postDeliveredOrder,
  postPurchase,
  postSale,
  postSaleCancel,
  postStockChange,
  postSupplierLedger,
  type VatSetting,
} from "../domain/posting-rules";
import {
  accountLedger,
  balanceSheet,
  closingEntry,
  fiscalYear,
  incomeStatement,
  trialBalance,
  type AccountLedger,
  type BalanceSheet,
  type IncomeStatement,
  type LedgerAccount,
  type Period,
  type PostedLine,
  type TrialBalance,
} from "../domain/reports";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Executor = Database | Tx;
type Row = Record<string, unknown>;

export class AccountingError extends Error {
  constructor(
    readonly code:
      | "invalid_input"
      | "not_found"
      | "locked"
      | "not_reversible"
      | "already_reversed"
      | "year_not_ended"
      | "year_closed"
      | "year_not_closed"
      | "checklist"
      | "duplicate",
  ) {
    super(code);
    this.name = "AccountingError";
  }
}

export interface AccountingSettings {
  lockDate: string | null;
  vat: VatSetting;
}

export interface SyncResult {
  posted: number;
  failed: Array<{ sourceType: SourceType; sourceId: string; error: string }>;
}

export interface Reconciliation {
  inventory: { booksAgorot: number; stockAgorot: number };
  receivables: { booksAgorot: number; ledgerAgorot: number };
  payables: { booksAgorot: number; ledgerAgorot: number };
  cashAgorot: number;
  pending: number;
}

export interface CloseChecklist {
  year: number;
  yearEnded: boolean;
  closed: boolean;
  pending: number;
  trialBalanced: boolean;
  stockCountPosted: boolean;
  lastCountDate: string | null;
  netProfitAgorot: number;
  lockDate: string | null;
}

export interface Overview {
  settings: AccountingSettings;
  cashAgorot: number;
  bankAgorot: number;
  receivablesAgorot: number;
  payablesAgorot: number;
  inventoryAgorot: number;
  profit: IncomeStatement;
  pending: number;
}

export interface PartyOption {
  type: PartyType;
  id: string;
  name: string;
}

const int = (value: unknown) => Number(value ?? 0);
const str = (value: unknown) =>
  value === null || value === undefined ? null : String(value);
const storeDate = (column: string) =>
  sql.raw(`((${column}) at time zone 'Asia/Hebron')::date::text`);

const dateSchema = z.iso.date();

const cashMoveSchema = z.object({
  idempotencyKey: z.uuid(),
  date: dateSchema,
  kind: z.enum(cashMoveKinds),
  amountAgorot: z.number().int().min(1).max(100_000_000),
  expenseAccountId: z.uuid().nullable().optional(),
  paidFrom: z.enum(["cash", "bank"]).optional(),
  note: z.string().trim().max(160).optional(),
});
export type CashMoveRequest = z.input<typeof cashMoveSchema>;

/** A pending document with the moment it happened, so backfill posts in order. */
interface Pending {
  at: number;
  rank: number;
  draft: JournalDraft | null;
}

export class AccountingService {
  constructor(private readonly database: Database) {}

  // ---------- chart and settings ----------

  private async ensureChart(executor: Executor): Promise<void> {
    await executor
      .insert(schema.accountingAccounts)
      .values(
        defaultAccounts.map((account) => ({
          code: account.code,
          systemKey: account.key,
          nameAr: account.nameAr,
          type: account.type,
        })),
      )
      .onConflictDoNothing();
    await executor
      .insert(schema.accountingSettings)
      .values({ id: 1 })
      .onConflictDoNothing();
  }

  private async accounts(executor: Executor): Promise<LedgerAccount[]> {
    const rows = await executor
      .select()
      .from(schema.accountingAccounts)
      .orderBy(asc(schema.accountingAccounts.code));
    return rows.map((row) => ({
      id: row.id,
      key: row.systemKey,
      code: row.code,
      nameAr: row.nameAr,
      type: row.type as AccountType,
    }));
  }

  private async readSettings(executor: Executor): Promise<AccountingSettings> {
    const [row] = await executor
      .select()
      .from(schema.accountingSettings)
      .where(eq(schema.accountingSettings.id, 1));
    return {
      lockDate: row?.lockDate ?? null,
      vat: {
        enabled: row?.vatEnabled ?? false,
        rateBasisPoints: row?.vatRateBasisPoints ?? 1600,
        from: row?.vatFrom ?? null,
      },
    };
  }

  async getSettings(actor: AdminActor): Promise<AccountingSettings> {
    assertPermission(actor, "accounting.view");
    await this.ensureChart(this.database);
    return this.readSettings(this.database);
  }

  async listAccounts(actor: AdminActor): Promise<LedgerAccount[]> {
    assertPermission(actor, "accounting.view");
    await this.ensureChart(this.database);
    return this.accounts(this.database);
  }

  /** The categories offered when recording an expense: the defaults, then the owner's own. */
  async expenseCategories(actor: AdminActor): Promise<LedgerAccount[]> {
    const accounts = await this.listAccounts(actor);
    return accounts.filter(
      (account) =>
        account.type === "expense" &&
        (account.key === null ||
          defaultExpenseKeys.includes(account.key as SystemAccountKey)),
    );
  }

  async addExpenseCategory(
    actor: AdminActor,
    name: string,
  ): Promise<LedgerAccount> {
    assertPermission(actor, "accounting.record");
    const nameAr = name.trim().replace(/\s+/g, " ");
    if (nameAr.length < 2 || nameAr.length > 60) {
      throw new AccountingError("invalid_input");
    }
    return this.database.transaction(async (tx) => {
      await this.ensureChart(tx);
      const existing = await this.accounts(tx);
      if (existing.some((account) => account.nameAr === nameAr)) {
        throw new AccountingError("duplicate");
      }
      const code = nextCustomExpenseCode(
        existing.map((account) => account.code),
      );
      const [row] = await tx
        .insert(schema.accountingAccounts)
        .values({ code, nameAr, type: "expense" })
        .returning();
      if (!row) throw new AccountingError("invalid_input");
      return {
        id: row.id,
        key: null,
        code: row.code,
        nameAr: row.nameAr,
        type: "expense" as const,
      };
    });
  }

  async updateVat(
    actor: AdminActor,
    input: { enabled: boolean; from: string | null },
  ): Promise<void> {
    assertPermission(actor, "accounting.close");
    if (input.enabled && !dateSchema.safeParse(input.from).success) {
      throw new AccountingError("invalid_input");
    }
    await this.database.transaction(async (tx) => {
      await this.ensureChart(tx);
      const before = await this.readSettings(tx);
      // Turning VAT on changes how documents are split, so it may not reach into a closed period.
      if (
        input.enabled &&
        before.lockDate !== null &&
        (input.from ?? "") <= before.lockDate
      ) {
        throw new AccountingError("locked");
      }
      await tx
        .update(schema.accountingSettings)
        .set({
          vatEnabled: input.enabled,
          vatFrom: input.enabled ? input.from : before.vat.from,
          updatedBy: actor.id,
          updatedAt: new Date(),
        })
        .where(eq(schema.accountingSettings.id, 1));
      await tx.insert(schema.adminAuditEvents).values({
        adminUserId: actor.id,
        actionType: "accounting_vat",
        entityType: "accounting_settings",
        entityId: "1",
        beforeState: { enabled: before.vat.enabled, from: before.vat.from },
        afterState: { enabled: input.enabled, from: input.from },
      });
    });
  }

  // ---------- automatic posting ----------

  /** Every source document that should be in the books and is not yet. Pure reads. */
  private async pendingDrafts(
    executor: Executor,
    vat: VatSetting,
  ): Promise<JournalDraft[]> {
    const pending: Pending[] = [];
    const notPosted = (type: SourceType, idColumn: string) =>
      sql.raw(
        `not exists (select 1 from journal_entries e where e.source_type = '${type}' and e.source_id = (${idColumn})::text)`,
      );
    const run = async (query: ReturnType<typeof sql>) =>
      (await executor.execute(query)) as unknown as Row[];
    const ts = (value: unknown) => new Date(String(value)).getTime();

    const sales = await run(sql`
      select i.id, i.invoice_number, i.customer_id, i.subtotal_agorot, i.discount_agorot, i.total_agorot,
        i.created_at, ${storeDate("i.created_at")} as date,
        coalesce((select -sum(m.value_delta_agorot) from stock_movements m
          join customer_invoice_lines l on l.id = m.customer_invoice_line_id
          where l.invoice_id = i.id and m.reason <> 'customer_return'), 0)::int as stock_out
      from customer_invoices i
      where ${notPosted("sale", "i.id")}`);
    for (const row of sales) {
      pending.push({
        at: ts(row.created_at),
        rank: 0,
        draft: postSale(
          {
            id: String(row.id),
            invoiceNumber: int(row.invoice_number),
            date: String(row.date),
            customerId: str(row.customer_id),
            subtotalAgorot: int(row.subtotal_agorot),
            discountAgorot: int(row.discount_agorot),
            totalAgorot: int(row.total_agorot),
            stockValueOutAgorot: int(row.stock_out),
          },
          vat,
        ),
      });
    }

    const cancels = await run(sql`
      select i.id, i.invoice_number, i.customer_id, i.total_agorot, i.cancelled_at,
        ${storeDate("i.cancelled_at")} as date, ${storeDate("i.created_at")} as sale_date,
        coalesce((select sum(m.value_delta_agorot) from stock_movements m
          join customer_invoice_lines l on l.id = m.customer_invoice_line_id
          where l.invoice_id = i.id and m.reason = 'customer_return'), 0)::int as stock_back
      from customer_invoices i
      where i.cancelled_at is not null and ${notPosted("sale_cancel", "i.id")}`);
    for (const row of cancels) {
      pending.push({
        at: ts(row.cancelled_at),
        rank: 1,
        draft: postSaleCancel(
          {
            id: String(row.id),
            invoiceNumber: int(row.invoice_number),
            date: String(row.date),
            customerId: str(row.customer_id),
            totalAgorot: int(row.total_agorot),
            stockValueBackAgorot: int(row.stock_back),
          },
          vat,
          String(row.sale_date),
        ),
      });
    }

    const payments = await run(sql`
      select p.id, p.customer_id, p.amount_agorot, p.created_at, ${storeDate("p.created_at")} as date,
        i.invoice_number
      from customer_payments p
      left join customer_invoices i on i.id = p.invoice_id
      where ${notPosted("customer_payment", "p.id")}`);
    for (const row of payments) {
      pending.push({
        at: ts(row.created_at),
        rank: 2,
        draft: postCustomerPayment({
          id: String(row.id),
          date: String(row.date),
          customerId: str(row.customer_id),
          amountAgorot: int(row.amount_agorot),
          invoiceNumber:
            row.invoice_number === null ? null : int(row.invoice_number),
        }),
      });
    }

    const customerAdjustments = await run(sql`
      select c.id, c.customer_id, c.amount_agorot, c.note, c.created_at, ${storeDate("c.created_at")} as date
      from customer_ledger_entries c
      where c.type = 'adjustment' and ${notPosted("customer_adjustment", "c.id")}`);
    for (const row of customerAdjustments) {
      pending.push({
        at: ts(row.created_at),
        rank: 3,
        draft: postCustomerAdjustment({
          id: String(row.id),
          date: String(row.date),
          partyId: String(row.customer_id),
          amountAgorot: int(row.amount_agorot),
          note: str(row.note),
        }),
      });
    }

    const purchases = await run(sql`
      select p.id, p.supplier_id, p.reference, p.invoice_date::text as date, p.total_agorot, p.tax_agorot, p.created_at,
        coalesce((select sum(m.value_delta_agorot) from stock_movements m
          join purchase_invoice_items it on it.id = m.purchase_invoice_item_id
          where it.invoice_id = p.id), 0)::int as stock_in
      from purchase_invoices p
      where ${notPosted("purchase", "p.id")}`);
    for (const row of purchases) {
      pending.push({
        at: ts(row.created_at),
        rank: 0,
        draft: postPurchase(
          {
            id: String(row.id),
            date: String(row.date),
            supplierId: String(row.supplier_id),
            reference: str(row.reference),
            totalAgorot: int(row.total_agorot),
            taxAgorot: row.tax_agorot === null ? null : int(row.tax_agorot),
            stockValueInAgorot: int(row.stock_in),
          },
          vat,
        ),
      });
    }

    const supplierEntries = await run(sql`
      select s.id, s.supplier_id, s.type::text as type, s.amount_agorot, s.note, s.created_at,
        coalesce(p.invoice_date::text, ${storeDate("s.created_at")}) as date
      from supplier_ledger_entries s
      left join purchase_invoices p on p.id = s.purchase_invoice_id
      where s.type in ('payment', 'correction')
        and not exists (select 1 from journal_entries e
          where e.source_type in ('supplier_payment', 'supplier_adjustment') and e.source_id = s.id::text)`);
    for (const row of supplierEntries) {
      pending.push({
        at: ts(row.created_at),
        rank: 2,
        draft: postSupplierLedger({
          id: String(row.id),
          date: String(row.date),
          supplierId: String(row.supplier_id),
          type: row.type === "payment" ? "payment" : "correction",
          amountAgorot: int(row.amount_agorot),
          note: str(row.note),
        }),
      });
    }

    const orders = await run(sql`
      select o.id, o.public_reference, o.items_subtotal_agorot, coalesce(o.delivery_fee_agorot, 0) as fee,
        h.delivered_at, ${storeDate("h.delivered_at")} as date,
        coalesce((select -sum(m.value_delta_agorot) from stock_movements m
          where m.order_id = o.id and m.reason = 'order_fulfillment'), 0)::int as stock_out
      from orders o
      join lateral (
        select coalesce(max(x.created_at), o.created_at) as delivered_at
        from order_status_history x where x.order_id = o.id and x.new_status = 'delivered'
      ) h on true
      where o.status = 'delivered' and not o.is_test and ${notPosted("order", "o.id")}`);
    for (const row of orders) {
      pending.push({
        at: ts(row.delivered_at),
        rank: 0,
        draft: postDeliveredOrder(
          {
            id: String(row.id),
            reference: String(row.public_reference),
            date: String(row.date),
            itemsSubtotalAgorot: int(row.items_subtotal_agorot),
            deliveryFeeAgorot: int(row.fee),
            stockValueOutAgorot: int(row.stock_out),
          },
          vat,
        ),
      });
    }

    // Stock changes that no sale, purchase or order already carries: counts, damage, opening stock.
    const movements = await run(sql`
      select m.id, m.reason::text as reason, m.value_delta_agorot, m.created_at, ${storeDate("m.created_at")} as date,
        p.name_ar as product_name
      from stock_movements m
      left join inventory_items it on it.id = m.inventory_item_id
      left join product_variants v on v.id = it.variant_id
      left join products p on p.id = v.product_id
      where m.value_delta_agorot <> 0
        and m.purchase_invoice_item_id is null
        and m.customer_invoice_line_id is null
        and m.order_id is null
        and ${notPosted("stock", "m.id")}`);
    for (const row of movements) {
      pending.push({
        at: ts(row.created_at),
        rank: 1,
        draft: postStockChange({
          id: String(row.id),
          date: String(row.date),
          reason: String(row.reason) as StockMovementReason,
          valueDeltaAgorot: int(row.value_delta_agorot),
          productName: str(row.product_name),
        }),
      });
    }

    return pending
      .filter(
        (item): item is Pending & { draft: JournalDraft } =>
          item.draft !== null,
      )
      .sort(
        (a, b) =>
          a.draft.date.localeCompare(b.draft.date) ||
          a.at - b.at ||
          a.rank - b.rank,
      )
      .map((item) => item.draft);
  }

  private async insertDraft(
    tx: Tx,
    draft: JournalDraft,
    accountIds: Map<string, string>,
    actorId: string | null,
  ): Promise<string | null> {
    const resolve = (ref: AccountRef) => {
      const id = ref.startsWith("account:")
        ? ref.slice(8)
        : accountIds.get(ref);
      if (!id) throw new Error(`unknown account ${ref}`);
      return id;
    };
    const [entry] = await tx
      .insert(schema.journalEntries)
      .values({
        entryDate: draft.date,
        sourceType: draft.sourceType,
        sourceId: draft.sourceId,
        description: draft.description.slice(0, 240),
        reversesEntryId: draft.reversesEntryId ?? null,
        createdBy: actorId,
      })
      .onConflictDoNothing()
      .returning({ id: schema.journalEntries.id });
    if (!entry) return null;
    await tx.insert(schema.journalLines).values(
      draft.lines.map((line, index) => ({
        entryId: entry.id,
        lineNo: index + 1,
        accountId: resolve(line.account),
        debitAgorot: line.debitAgorot,
        creditAgorot: line.creditAgorot,
        partyType: line.party?.type ?? null,
        partyId: line.party?.id ?? null,
        memo: line.memo ?? null,
      })),
    );
    // Check the balance now rather than at commit, so one bad entry cannot sink the whole run.
    await tx.execute(
      sql`set constraints journal_entries_balanced, journal_lines_balanced immediate`,
    );
    await tx.execute(
      sql`set constraints journal_entries_balanced, journal_lines_balanced deferred`,
    );
    return entry.id;
  }

  /** A document dated inside a closed period is posted on the first open day instead. */
  private datedAfterLock(
    draft: JournalDraft,
    lockDate: string | null,
  ): JournalDraft {
    if (lockDate === null || draft.date > lockDate) return draft;
    return {
      ...draft,
      date: addDays(lockDate, 1),
      description:
        `${draft.description} (تاريخه ${draft.date} ضمن فترة مقفلة)`.slice(
          0,
          240,
        ),
    };
  }

  /**
   * Posts every document not yet in the books, oldest first. Idempotent: each source document has one
   * entry (unique source key), and runs are serialised with an advisory lock. Also the backfill.
   */
  async sync(actorId: string | null = null): Promise<SyncResult> {
    return this.database.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('accounting_sync'))`,
      );
      await this.ensureChart(tx);
      const settings = await this.readSettings(tx);
      const accounts = await this.accounts(tx);
      const accountIds = new Map(
        accounts.filter((a) => a.key).map((a) => [a.key as string, a.id]),
      );
      const drafts = await this.pendingDrafts(tx, settings.vat);
      const result: SyncResult = { posted: 0, failed: [] };
      for (const original of drafts) {
        const draft = this.datedAfterLock(original, settings.lockDate);
        try {
          const id = await tx.transaction((savepoint) =>
            this.insertDraft(savepoint, draft, accountIds, actorId),
          );
          if (id) result.posted += 1;
        } catch (error) {
          result.failed.push({
            sourceType: draft.sourceType,
            sourceId: draft.sourceId,
            error:
              error instanceof Error ? error.message.slice(0, 200) : "error",
          });
        }
      }
      return result;
    });
  }

  /** Safe to call after any operation: never throws into the caller's flow. */
  async syncQuietly(): Promise<void> {
    try {
      await this.sync();
    } catch (error) {
      console.error("accounting sync failed", error);
    }
  }

  async pendingCount(executor: Executor = this.database): Promise<number> {
    const settings = await this.readSettings(executor);
    return (await this.pendingDrafts(executor, settings.vat)).length;
  }

  /** What a backfill would post, by document type (for a dry run). */
  async pendingByType(): Promise<Record<string, number>> {
    await this.ensureChart(this.database);
    const settings = await this.readSettings(this.database);
    const counts: Record<string, number> = {};
    for (const draft of await this.pendingDrafts(this.database, settings.vat)) {
      counts[draft.sourceType] = (counts[draft.sourceType] ?? 0) + 1;
    }
    return counts;
  }

  // ---------- reading the books ----------

  private async postedLines(
    executor: Executor,
    upTo: string,
  ): Promise<PostedLine[]> {
    const rows = await executor
      .select({
        entryId: schema.journalEntries.id,
        entryNo: schema.journalEntries.entryNo,
        date: schema.journalEntries.entryDate,
        sourceType: schema.journalEntries.sourceType,
        sourceId: schema.journalEntries.sourceId,
        description: schema.journalEntries.description,
        accountId: schema.journalLines.accountId,
        debitAgorot: schema.journalLines.debitAgorot,
        creditAgorot: schema.journalLines.creditAgorot,
        partyType: schema.journalLines.partyType,
        partyId: schema.journalLines.partyId,
      })
      .from(schema.journalLines)
      .innerJoin(
        schema.journalEntries,
        eq(schema.journalEntries.id, schema.journalLines.entryId),
      )
      .where(lte(schema.journalEntries.entryDate, upTo))
      .orderBy(
        asc(schema.journalEntries.entryDate),
        asc(schema.journalEntries.entryNo),
        asc(schema.journalLines.lineNo),
      );
    return rows.map((row) => ({
      ...row,
      sourceType: row.sourceType as SourceType,
      partyType: row.partyType as PartyType | null,
    }));
  }

  private async books(actor: AdminActor, upTo: string) {
    assertPermission(actor, "accounting.view");
    await this.syncQuietly();
    const accounts = await this.accounts(this.database);
    const lines = await this.postedLines(this.database, upTo);
    return { accounts, lines };
  }

  private static balanceOfKey(
    sheet: BalanceSheet,
    key: SystemAccountKey,
  ): number {
    return (
      [...sheet.assets, ...sheet.liabilities, ...sheet.equity].find(
        (row) => row.account.key === key,
      )?.amountAgorot ?? 0
    );
  }

  async overview(actor: AdminActor, period: Period): Promise<Overview> {
    const { accounts, lines } = await this.books(actor, period.to);
    const sheet = balanceSheet(accounts, lines, period.to);
    const key = (k: SystemAccountKey) =>
      AccountingService.balanceOfKey(sheet, k);
    return {
      settings: await this.readSettings(this.database),
      cashAgorot: key("cash"),
      bankAgorot: key("bank"),
      receivablesAgorot: key("receivables"),
      payablesAgorot: key("payables"),
      inventoryAgorot: key("inventory"),
      profit: incomeStatement(accounts, lines, period),
      pending: await this.pendingCount(),
    };
  }

  async incomeStatement(
    actor: AdminActor,
    period: Period,
  ): Promise<IncomeStatement> {
    const { accounts, lines } = await this.books(actor, period.to);
    return incomeStatement(accounts, lines, period);
  }

  async balanceSheet(actor: AdminActor, asOf: string): Promise<BalanceSheet> {
    const { accounts, lines } = await this.books(actor, asOf);
    return balanceSheet(accounts, lines, asOf);
  }

  async trialBalance(actor: AdminActor, period: Period): Promise<TrialBalance> {
    const { accounts, lines } = await this.books(actor, period.to);
    return trialBalance(accounts, lines, period);
  }

  async accountLedger(
    actor: AdminActor,
    accountKeyOrId: string,
    period: Period,
    party?: { type: PartyType; id: string } | null,
  ): Promise<{ account: LedgerAccount; ledger: AccountLedger }> {
    const { accounts, lines } = await this.books(actor, period.to);
    const account = accounts.find(
      (a) => a.id === accountKeyOrId || a.key === accountKeyOrId,
    );
    if (!account) throw new AccountingError("not_found");
    const ledger = accountLedger(
      account.type,
      lines.filter(
        (line) =>
          line.accountId === account.id &&
          (!party ||
            (line.partyType === party.type && line.partyId === party.id)),
      ),
      period,
    );
    return { account, ledger };
  }

  /** كشف حساب: a customer's or supplier's movements and running balance. */
  async partyStatement(
    actor: AdminActor,
    party: { type: PartyType; id: string },
    period: Period,
  ): Promise<{ name: string; account: LedgerAccount; ledger: AccountLedger }> {
    const name = await this.partyName(party);
    if (!name) throw new AccountingError("not_found");
    const result = await this.accountLedger(
      actor,
      party.type === "customer" ? "receivables" : "payables",
      period,
      party,
    );
    return { name, ...result };
  }

  private async partyName(party: {
    type: PartyType;
    id: string;
  }): Promise<string | null> {
    if (!z.uuid().safeParse(party.id).success) return null;
    if (party.type === "customer") {
      const [row] = await this.database
        .select({ name: schema.customers.name })
        .from(schema.customers)
        .where(eq(schema.customers.id, party.id));
      return row?.name ?? null;
    }
    const [row] = await this.database
      .select({ name: schema.suppliers.nameAr })
      .from(schema.suppliers)
      .where(eq(schema.suppliers.id, party.id));
    return row?.name ?? null;
  }

  async parties(actor: AdminActor): Promise<PartyOption[]> {
    assertPermission(actor, "accounting.view");
    const [customers, suppliers] = await Promise.all([
      this.database
        .select({ id: schema.customers.id, name: schema.customers.name })
        .from(schema.customers)
        .orderBy(asc(schema.customers.name)),
      this.database
        .select({ id: schema.suppliers.id, name: schema.suppliers.nameAr })
        .from(schema.suppliers)
        .orderBy(asc(schema.suppliers.nameAr)),
    ]);
    return [
      ...customers.map((row) => ({ type: "customer" as const, ...row })),
      ...suppliers.map((row) => ({ type: "supplier" as const, ...row })),
    ];
  }

  /** The journal: entries with their lines, newest last. */
  async journal(
    actor: AdminActor,
    period: Period,
  ): Promise<
    Array<{
      entryId: string;
      entryNo: number;
      date: string;
      sourceType: SourceType;
      description: string;
      lines: Array<{
        accountName: string;
        debitAgorot: number;
        creditAgorot: number;
      }>;
    }>
  > {
    const { accounts, lines } = await this.books(actor, period.to);
    const names = new Map(accounts.map((a) => [a.id, a.nameAr]));
    const entries = new Map<
      string,
      {
        entryId: string;
        entryNo: number;
        date: string;
        sourceType: SourceType;
        description: string;
        lines: Array<{
          accountName: string;
          debitAgorot: number;
          creditAgorot: number;
        }>;
      }
    >();
    for (const line of lines) {
      if (line.date < period.from) continue;
      const entry = entries.get(line.entryId) ?? {
        entryId: line.entryId,
        entryNo: line.entryNo,
        date: line.date,
        sourceType: line.sourceType,
        description: line.description,
        lines: [],
      };
      entry.lines.push({
        accountName: names.get(line.accountId) ?? "",
        debitAgorot: line.debitAgorot,
        creditAgorot: line.creditAgorot,
      });
      entries.set(line.entryId, entry);
    }
    return [...entries.values()];
  }

  /** جرد الحسابات: the books against the stock value and the customer and supplier ledgers. */
  async reconcile(actor: AdminActor): Promise<Reconciliation> {
    const { accounts, lines } = await this.books(actor, "9999-12-31");
    const sheet = balanceSheet(accounts, lines, "9999-12-31");
    const key = (k: SystemAccountKey) =>
      AccountingService.balanceOfKey(sheet, k);
    const [row] = (await this.database.execute(sql`
      select
        (select coalesce(sum(stock_value_agorot), 0) from inventory_items)::bigint as stock,
        (select coalesce(sum(amount_agorot), 0) from customer_ledger_entries)::bigint as customers,
        (select coalesce(sum(amount_agorot), 0) from supplier_ledger_entries)::bigint as suppliers
    `)) as unknown as Row[];
    return {
      inventory: {
        booksAgorot: key("inventory"),
        stockAgorot: int(row?.stock),
      },
      receivables: {
        booksAgorot: key("receivables"),
        ledgerAgorot: int(row?.customers),
      },
      payables: {
        booksAgorot: key("payables"),
        ledgerAgorot: int(row?.suppliers),
      },
      cashAgorot: key("cash"),
      pending: await this.pendingCount(),
    };
  }

  // ---------- entries the owner records ----------

  async recordCashMove(
    actor: AdminActor,
    input: CashMoveRequest,
  ): Promise<{ entryId: string; replayed: boolean }> {
    assertPermission(actor, "accounting.record");
    const parsed = cashMoveSchema.safeParse(input);
    if (!parsed.success) throw new AccountingError("invalid_input");
    const data = parsed.data;
    if (data.date > todayInStoreZone())
      throw new AccountingError("invalid_input");
    return this.database.transaction(async (tx) => {
      await this.ensureChart(tx);
      const [existing] = await tx
        .select({ id: schema.journalEntries.id })
        .from(schema.journalEntries)
        .where(
          and(
            eq(schema.journalEntries.sourceType, "manual"),
            eq(schema.journalEntries.sourceId, data.idempotencyKey),
          ),
        );
      if (existing) return { entryId: existing.id, replayed: true };
      const settings = await this.readSettings(tx);
      if (settings.lockDate !== null && data.date <= settings.lockDate) {
        throw new AccountingError("locked");
      }
      const accounts = await this.accounts(tx);
      let expenseAccount: AccountRef | null = null;
      if (data.kind === "expense") {
        const account = accounts.find((a) => a.id === data.expenseAccountId);
        if (!account || account.type !== "expense") {
          throw new AccountingError("invalid_input");
        }
        expenseAccount = `account:${account.id}`;
      }
      const draft = postCashMove({
        id: data.idempotencyKey,
        date: data.date,
        kind: data.kind,
        amountAgorot: data.amountAgorot,
        expenseAccount,
        paidFrom: data.paidFrom,
        note: data.note || null,
      });
      if (!draft) throw new AccountingError("invalid_input");
      const ids = new Map(
        accounts.filter((a) => a.key).map((a) => [a.key as string, a.id]),
      );
      const entryId = await this.insertDraft(tx, draft, ids, actor.id);
      if (!entryId) throw new AccountingError("duplicate");
      await tx.insert(schema.adminAuditEvents).values({
        adminUserId: actor.id,
        actionType: "accounting_cash_move",
        entityType: "journal_entry",
        entityId: entryId,
        afterState: {
          kind: data.kind,
          amountAgorot: data.amountAgorot,
          date: data.date,
        },
      });
      return { entryId, replayed: false };
    });
  }

  /** Corrects a hand-made entry with a reversing one; documents are corrected at their source instead. */
  async reverseManualEntry(
    actor: AdminActor,
    entryId: string,
    reason: string,
  ): Promise<void> {
    assertPermission(actor, "accounting.record");
    const note = reason.trim();
    if (
      !z.uuid().safeParse(entryId).success ||
      note.length < 2 ||
      note.length > 120
    ) {
      throw new AccountingError("invalid_input");
    }
    await this.database.transaction(async (tx) => {
      const [entry] = await tx
        .select()
        .from(schema.journalEntries)
        .where(eq(schema.journalEntries.id, entryId));
      if (!entry) throw new AccountingError("not_found");
      if (entry.sourceType !== "manual")
        throw new AccountingError("not_reversible");
      const lines = await tx
        .select()
        .from(schema.journalLines)
        .where(eq(schema.journalLines.entryId, entry.id))
        .orderBy(asc(schema.journalLines.lineNo));
      const settings = await this.readSettings(tx);
      const today = todayInStoreZone();
      const date =
        settings.lockDate !== null && today <= settings.lockDate
          ? addDays(settings.lockDate, 1)
          : today;
      const reversal = reverseEntry(
        {
          description: entry.description,
          lines: lines.map((line) => ({
            account: `account:${line.accountId}` as const,
            debitAgorot: line.debitAgorot,
            creditAgorot: line.creditAgorot,
            party: line.partyType
              ? { type: line.partyType as PartyType, id: String(line.partyId) }
              : null,
          })),
        },
        {
          date,
          sourceType: "reversal",
          sourceId: entry.id,
          reversesEntryId: entry.id,
          description: `عكس: ${entry.description} — ${note}`,
        },
      );
      const id = await this.insertDraft(tx, reversal, new Map(), actor.id);
      if (!id) throw new AccountingError("already_reversed");
      await tx.insert(schema.adminAuditEvents).values({
        adminUserId: actor.id,
        actionType: "accounting_reverse",
        entityType: "journal_entry",
        entityId: entry.id,
        afterState: { reversalId: id, reason: note },
      });
    });
  }

  /** Hand-made entries in a period, with whether each was already reversed. */
  async manualEntries(actor: AdminActor, period: Period) {
    assertPermission(actor, "accounting.view");
    const rows = (await this.database.execute(sql`
      select e.id, e.entry_no, e.entry_date::text as date, e.description,
        (select sum(l.debit_agorot) from journal_lines l where l.entry_id = e.id)::int as amount,
        exists (select 1 from journal_entries r where r.reverses_entry_id = e.id) as reversed
      from journal_entries e
      where e.source_type = 'manual' and e.entry_date between ${period.from} and ${period.to}
      order by e.entry_date desc, e.entry_no desc
      limit 200
    `)) as unknown as Row[];
    return rows.map((row) => ({
      id: String(row.id),
      entryNo: int(row.entry_no),
      date: String(row.date),
      description: String(row.description),
      amountAgorot: int(row.amount),
      reversed: Boolean(row.reversed),
    }));
  }

  // ---------- year-end close ----------

  private async yearState(executor: Executor, year: number) {
    const events = await executor
      .select()
      .from(schema.accountingPeriodEvents)
      .where(eq(schema.accountingPeriodEvents.fiscalYear, year))
      .orderBy(asc(schema.accountingPeriodEvents.createdAt));
    const last = events.at(-1);
    return {
      closed: last?.action === "close",
      lastClose:
        [...events].reverse().find((event) => event.action === "close") ?? null,
      closeCount: events.filter((event) => event.action === "close").length,
    };
  }

  async closeChecklist(
    actor: AdminActor,
    year: number,
  ): Promise<CloseChecklist> {
    assertPermission(actor, "accounting.view");
    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
      throw new AccountingError("invalid_input");
    }
    const range = fiscalYear(year);
    const { accounts, lines } = await this.books(actor, range.to);
    const settings = await this.readSettings(this.database);
    const state = await this.yearState(this.database, year);
    // A stock count counts when its corrections were posted in the last month of the year or after it.
    const [count] = (await this.database.execute(sql`
      select max(${storeDate("m.created_at")}) as last
      from stock_movements m
      where m.reason = 'correction'
        and (m.created_at at time zone 'Asia/Hebron')::date >= ${addDays(range.to, -30)}::date
    `)) as unknown as Row[];
    const lastCountDate = str(count?.last);
    return {
      year,
      yearEnded: todayInStoreZone() >= range.to,
      closed: state.closed,
      pending: await this.pendingCount(),
      trialBalanced: trialBalance(accounts, lines, range).balanced,
      stockCountPosted: lastCountDate !== null,
      lastCountDate,
      netProfitAgorot: incomeStatement(accounts, lines, range).netProfitAgorot,
      lockDate: settings.lockDate,
    };
  }

  /**
   * Closes a year: posts the closing entry (profit and loss into retained earnings) and locks every date
   * up to 31 December. Balance-sheet accounts simply carry on into the new year.
   */
  async closeYear(
    actor: AdminActor,
    input: { year: number; stockCountConfirmed: boolean },
  ): Promise<{ entryId: string | null }> {
    assertPermission(actor, "accounting.close");
    const checklist = await this.closeChecklist(actor, input.year);
    if (!checklist.yearEnded) throw new AccountingError("year_not_ended");
    if (checklist.closed) throw new AccountingError("year_closed");
    if (
      checklist.pending > 0 ||
      !checklist.trialBalanced ||
      !(checklist.stockCountPosted || input.stockCountConfirmed)
    ) {
      throw new AccountingError("checklist");
    }
    const range = fiscalYear(input.year);
    return this.database.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('accounting_sync'))`,
      );
      const settings = await this.readSettings(tx);
      if (settings.lockDate !== null && settings.lockDate >= range.to) {
        throw new AccountingError("locked");
      }
      const state = await this.yearState(tx, input.year);
      if (state.closed) throw new AccountingError("year_closed");
      const accounts = await this.accounts(tx);
      const lines = await this.postedLines(tx, range.to);
      const draft = closingEntry(
        accounts,
        lines,
        input.year,
        `${input.year}:${state.closeCount + 1}`,
      );
      const ids = new Map(
        accounts.filter((a) => a.key).map((a) => [a.key as string, a.id]),
      );
      const entryId = draft
        ? await this.insertDraft(tx, draft, ids, actor.id)
        : null;
      await tx
        .update(schema.accountingSettings)
        .set({ lockDate: range.to, updatedBy: actor.id, updatedAt: new Date() })
        .where(eq(schema.accountingSettings.id, 1));
      await tx.insert(schema.accountingPeriodEvents).values({
        action: "close",
        fiscalYear: input.year,
        entryId,
        lockDateBefore: settings.lockDate,
        lockDateAfter: range.to,
        details: {
          netProfitAgorot: checklist.netProfitAgorot,
          stockCountConfirmed: input.stockCountConfirmed,
          lastCountDate: checklist.lastCountDate,
        },
        createdBy: actor.id,
      });
      await tx.insert(schema.adminAuditEvents).values({
        adminUserId: actor.id,
        actionType: "accounting_year_close",
        entityType: "fiscal_year",
        entityId: String(input.year),
        beforeState: { lockDate: settings.lockDate },
        afterState: { lockDate: range.to, entryId },
      });
      return { entryId };
    });
  }

  /** Owner only: undoes the latest close with a reversing entry and moves the lock back. Logged. */
  async reopenYear(
    actor: AdminActor,
    input: { year: number; reason: string },
  ): Promise<void> {
    assertPermission(actor, "accounting.close");
    if (actor.role !== "owner") throw new AccountingError("invalid_input");
    const reason = input.reason.trim();
    if (reason.length < 3 || reason.length > 200)
      throw new AccountingError("invalid_input");
    const range = fiscalYear(input.year);
    await this.database.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('accounting_sync'))`,
      );
      const settings = await this.readSettings(tx);
      const state = await this.yearState(tx, input.year);
      if (!state.closed || !state.lastClose)
        throw new AccountingError("year_not_closed");
      // Only the latest closed year can be reopened, so locks always move back in order.
      if (settings.lockDate !== range.to) throw new AccountingError("locked");
      const lockBack = state.lastClose.lockDateBefore;
      await tx
        .update(schema.accountingSettings)
        .set({ lockDate: lockBack, updatedBy: actor.id, updatedAt: new Date() })
        .where(eq(schema.accountingSettings.id, 1));
      let reversalId: string | null = null;
      if (state.lastClose.entryId) {
        const closeEntryId = state.lastClose.entryId;
        const lines = await tx
          .select()
          .from(schema.journalLines)
          .where(eq(schema.journalLines.entryId, closeEntryId))
          .orderBy(asc(schema.journalLines.lineNo));
        const reversal = reverseEntry(
          {
            description: `إقفال سنة ${input.year}`,
            lines: lines.map((line) => ({
              account: `account:${line.accountId}` as const,
              debitAgorot: line.debitAgorot,
              creditAgorot: line.creditAgorot,
            })),
          },
          {
            date: range.to,
            sourceType: "year_reopen",
            sourceId: `${input.year}:${state.closeCount}`,
            reversesEntryId: closeEntryId,
            description: `إعادة فتح سنة ${input.year}: ${reason}`,
          },
        );
        reversalId = await this.insertDraft(tx, reversal, new Map(), actor.id);
      }
      await tx.insert(schema.accountingPeriodEvents).values({
        action: "reopen",
        fiscalYear: input.year,
        entryId: reversalId,
        lockDateBefore: settings.lockDate,
        lockDateAfter: lockBack,
        details: { reason },
        createdBy: actor.id,
      });
      await tx.insert(schema.adminAuditEvents).values({
        adminUserId: actor.id,
        actionType: "accounting_year_reopen",
        entityType: "fiscal_year",
        entityId: String(input.year),
        beforeState: { lockDate: settings.lockDate },
        afterState: { lockDate: lockBack, reason },
      });
    });
  }

  async periodEvents(actor: AdminActor) {
    assertPermission(actor, "accounting.view");
    return this.database
      .select()
      .from(schema.accountingPeriodEvents)
      .orderBy(asc(schema.accountingPeriodEvents.createdAt));
  }
}
