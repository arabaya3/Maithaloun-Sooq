import { eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { AdminOrderService } from "@/features/admin/application/admin-order-service";
import type { AdminActor } from "@/features/admin/domain/admin-actor";
import { AccountingService } from "@/features/accounting/application/accounting-service";
import { InventoryService } from "@/features/inventory/application/inventory-service";
import { OrderService } from "@/features/orders/application/order-service";
import type { OrderStatus } from "@/features/orders/domain/order-status";
import { PurchaseService } from "@/features/purchasing/application/purchase-service";
import { SupplierService } from "@/features/purchasing/application/supplier-service";
import { SalesService } from "@/features/sales/application/sales-service";
import * as schema from "@/server/db/schema";
import {
  resetTestDatabase,
  testDatabaseConnection,
} from "@/test/test-database";

import {
  OPERATIONS_TABLES,
  checkoutRequest,
  createOperatorActor,
  createOwnerActor,
} from "./support";

const { db, client } = testDatabaseConnection;
const accounting = new AccountingService(db);
const inventory = new InventoryService(db);
const purchases = new PurchaseService(db);
const suppliers = new SupplierService(db);
const sales = new SalesService(db);
const orders = new OrderService(db);
const adminOrders = new AdminOrderService(db);
const CLEANER = "general-cleaner--default";
const YEAR = { from: "2000-01-01", to: "2100-12-31" };

let owner: AdminActor;
let operator: AdminActor;

async function move(reference: string, next: OrderStatus) {
  const detail = (await adminOrders.getByPublicReference(owner, reference))!;
  await adminOrders.changeStatus(owner, {
    publicReference: reference,
    nextStatus: next,
    expectedVersion: detail.version,
  });
}

/** A month of real activity through the existing services. */
async function runShop() {
  await inventory.adjust(owner, {
    idempotencyKey: crypto.randomUUID(),
    variantId: CLEANER,
    reason: "opening_balance",
    quantityMilli: 10_000,
    unitCostAgorot: 200,
  });
  await purchases.post(owner, {
    idempotencyKey: crypto.randomUUID(),
    supplierName: "مورد المحاسبة",
    reference: "ACC-1",
    invoiceDate: "2026-09-01",
    source: "manual",
    lines: [
      {
        variantId: CLEANER,
        unit: "piece",
        quantityMilli: 5_000,
        packQuantity: 1,
        unitCostAgorot: 350,
        lineDiscountAgorot: 0,
      },
    ],
    discountAgorot: 0,
    taxAgorot: null,
    printedTotalAgorot: null,
    paidAgorot: 500,
    acknowledgeDuplicate: false,
  });
  const [supplier] = await db.select().from(schema.suppliers);
  await suppliers.recordPayment(owner, {
    supplierId: supplier!.id,
    amountAgorot: 400,
    idempotencyKey: crypto.randomUUID(),
  });
  const credit = await sales.post(owner, {
    idempotencyKey: crypto.randomUUID(),
    source: "manual",
    customerName: "زبون المحاسبة",
    lines: [{ variantId: CLEANER, quantityMilli: 3_000, unitPriceAgorot: 900 }],
    discountAgorot: 200,
    paidAgorot: 1_000,
  });
  await sales.recordPayment(owner, {
    customerId: credit.customerId!,
    amountAgorot: 500,
    idempotencyKey: crypto.randomUUID(),
  });
  const cash = await sales.post(operator, {
    idempotencyKey: crypto.randomUUID(),
    source: "manual",
    lines: [{ variantId: CLEANER, quantityMilli: 1_000, unitPriceAgorot: 900 }],
    discountAgorot: 0,
    paidAgorot: 900,
  });
  await sales.cancelInvoice(owner, {
    invoiceId: cash.invoiceId,
    reason: "خطأ",
  });
  const order = await orders.create(
    checkoutRequest([{ productId: "general-cleaner", quantity: 2 }]),
  );
  for (const next of [
    "confirmed",
    "preparing",
    "out_for_delivery",
    "delivered",
  ] as const) {
    await move(order.publicReference, next);
  }
  await inventory.adjust(owner, {
    idempotencyKey: crypto.randomUUID(),
    variantId: CLEANER,
    reason: "damaged",
    quantityMilli: 1_000,
  });
  const [rent] = await accounting.expenseCategories(owner);
  await accounting.recordCashMove(owner, {
    idempotencyKey: crypto.randomUUID(),
    date: "2026-09-02",
    kind: "expense",
    amountAgorot: 1_500,
    expenseAccountId: rent!.id,
  });
}

beforeAll(async () => {
  await resetTestDatabase();
  owner = await createOwnerActor();
  operator = await createOperatorActor();
});

beforeEach(async () => {
  await client.unsafe(
    `TRUNCATE TABLE ${OPERATIONS_TABLES.join(", ")} CASCADE`,
  );
});

describe("automatic posting", () => {
  it("posts every flow balanced and ties the books to stock and the ledgers", async () => {
    await runShop();
    const first = await accounting.sync();
    expect(first.failed).toEqual([]);
    expect(first.posted).toBeGreaterThan(0);

    const types = (await db.execute(
      sql`select source_type, count(*)::int as n from journal_entries group by 1 order by 1`,
    )) as unknown as Array<{ source_type: string; n: number }>;
    expect(types.map((row) => row.source_type)).toEqual([
      "customer_payment",
      "manual",
      "order",
      "purchase",
      "sale",
      "sale_cancel",
      "stock",
      "supplier_payment",
    ]);

    const check = await accounting.reconcile(owner);
    expect(check.pending).toBe(0);
    expect(check.inventory.booksAgorot).toBe(check.inventory.stockAgorot);
    expect(check.receivables.booksAgorot).toBe(check.receivables.ledgerAgorot);
    expect(check.payables.booksAgorot).toBe(check.payables.ledgerAgorot);

    const trial = await accounting.trialBalance(owner, YEAR);
    expect(trial.balanced).toBe(true);
    const sheet = await accounting.balanceSheet(owner, YEAR.to);
    expect(sheet.balanced).toBe(true);
    expect(sheet.assetsAgorot).toBe(
      sheet.liabilitiesAgorot + sheet.equityAgorot,
    );

    const pnl = await accounting.incomeStatement(owner, YEAR);
    // Sales 2700 - discount 200 + 900 cancelled out + order items, delivery fee.
    expect(
      pnl.revenue.find((row) => row.account.key === "sales_returns")
        ?.amountAgorot,
    ).toBe(-900);
    expect(
      pnl.costOfSales.find((row) => row.account.key === "damage")?.amountAgorot,
    ).toBeGreaterThan(0);

    const [customer] = await db.select().from(schema.customers);
    const statement = await accounting.partyStatement(
      owner,
      { type: "customer", id: customer!.id },
      YEAR,
    );
    expect(statement.ledger.closingAgorot).toBe(2_500 - 1_000 - 500);
  });

  it("is idempotent: the backfill can run any number of times", async () => {
    await runShop();
    const first = await accounting.sync();
    const again = await accounting.sync();
    const [both] = await Promise.all([accounting.sync(), accounting.sync()]);
    expect(again).toEqual({ posted: 0, failed: [] });
    expect(both.posted).toBe(0);
    const [count] = (await db.execute(
      sql`select count(*)::int as n from journal_entries`,
    )) as unknown as Array<{ n: number }>;
    expect(count!.n).toBe(first.posted + 1); // + the hand-made expense
  });

  it("the database refuses unbalanced, edited or deleted entries", async () => {
    await runShop();
    await accounting.sync();
    const [cash] = await db
      .select()
      .from(schema.accountingAccounts)
      .where(eq(schema.accountingAccounts.systemKey, "cash"));
    await expect(
      db.transaction(async (tx) => {
        const [entry] = await tx
          .insert(schema.journalEntries)
          .values({
            entryDate: "2026-09-03",
            sourceType: "manual",
            sourceId: crypto.randomUUID(),
            description: "غير متوازن",
          })
          .returning();
        await tx.insert(schema.journalLines).values({
          entryId: entry!.id,
          lineNo: 1,
          accountId: cash!.id,
          debitAgorot: 100,
        });
      }),
    ).rejects.toThrow();
    await expect(
      client.unsafe(
        "update journal_lines set debit_agorot = debit_agorot + 1 where debit_agorot > 0",
      ),
    ).rejects.toThrow(/append-only/);
    await expect(client.unsafe("delete from journal_entries")).rejects.toThrow(
      /append-only/,
    );
  });
});

describe("year-end close", () => {
  it("closes, locks the period, carries balances and reopens with an audit trail", async () => {
    await accounting.recordCashMove(owner, {
      idempotencyKey: crypto.randomUUID(),
      date: "2025-12-20",
      kind: "owner_deposit",
      amountAgorot: 50_000,
    });
    const [rent] = await accounting.expenseCategories(owner);
    await accounting.recordCashMove(owner, {
      idempotencyKey: crypto.randomUUID(),
      date: "2025-12-21",
      kind: "expense",
      amountAgorot: 8_000,
      expenseAccountId: rent!.id,
    });

    const checklist = await accounting.closeChecklist(owner, 2025);
    expect(checklist).toMatchObject({
      yearEnded: true,
      closed: false,
      pending: 0,
      trialBalanced: true,
      netProfitAgorot: -8_000,
    });
    await expect(
      accounting.closeYear(owner, { year: 2025, stockCountConfirmed: false }),
    ).rejects.toMatchObject({ code: "checklist" });
    await expect(
      accounting.closeYear(operator, { year: 2025, stockCountConfirmed: true }),
    ).rejects.toThrow();

    await accounting.closeYear(owner, {
      year: 2025,
      stockCountConfirmed: true,
    });
    expect((await accounting.getSettings(owner)).lockDate).toBe("2025-12-31");

    // Nothing can be posted on or before the lock date, by the app or directly.
    await expect(
      accounting.recordCashMove(owner, {
        idempotencyKey: crypto.randomUUID(),
        date: "2025-12-30",
        kind: "owner_deposit",
        amountAgorot: 100,
      }),
    ).rejects.toMatchObject({ code: "locked" });
    await expect(
      client.unsafe(
        "insert into journal_entries (entry_date, source_type, source_id, description) values ('2025-06-01', 'manual', 'x', 'x')",
      ),
    ).rejects.toThrow(/locked/);

    // The new year opens with the balance sheet only: profit sits in retained earnings.
    const sheet = await accounting.balanceSheet(owner, "2026-01-01");
    expect(sheet.unclosedProfitAgorot).toBe(0);
    expect(
      sheet.equity.find((row) => row.account.key === "retained_earnings")
        ?.amountAgorot,
    ).toBe(-8_000);
    expect(sheet.balanced).toBe(true);
    const pnl2025 = await accounting.incomeStatement(owner, {
      from: "2025-01-01",
      to: "2025-12-31",
    });
    expect(pnl2025.netProfitAgorot).toBe(-8_000);

    await expect(
      accounting.closeYear(owner, { year: 2025, stockCountConfirmed: true }),
    ).rejects.toMatchObject({ code: "year_closed" });

    await accounting.reopenYear(owner, { year: 2025, reason: "نسيت فاتورة" });
    expect((await accounting.getSettings(owner)).lockDate).toBeNull();
    const reopened = await accounting.balanceSheet(owner, "2026-01-01");
    expect(reopened.unclosedProfitAgorot).toBe(-8_000);
    const events = await accounting.periodEvents(owner);
    expect(events.map((event) => event.action)).toEqual(["close", "reopen"]);
    const audit = await db
      .select()
      .from(schema.adminAuditEvents)
      .where(eq(schema.adminAuditEvents.actionType, "accounting_year_reopen"));
    expect(audit).toHaveLength(1);

    // Closing again works and gets its own closing entry.
    await accounting.closeYear(owner, {
      year: 2025,
      stockCountConfirmed: true,
    });
    const [closes] = (await db.execute(
      sql`select count(*)::int as n from journal_entries where source_type = 'year_close'`,
    )) as unknown as Array<{ n: number }>;
    expect(closes!.n).toBe(2);
  });

  it("posts a late document from a closed period on the first open day", async () => {
    await accounting.recordCashMove(owner, {
      idempotencyKey: crypto.randomUUID(),
      date: "2025-12-20",
      kind: "owner_deposit",
      amountAgorot: 1_000,
    });
    await accounting.closeYear(owner, {
      year: 2025,
      stockCountConfirmed: true,
    });
    await inventory.adjust(owner, {
      idempotencyKey: crypto.randomUUID(),
      variantId: CLEANER,
      reason: "opening_balance",
      quantityMilli: 1_000,
      unitCostAgorot: 300,
    });
    await client.unsafe("alter table stock_movements disable trigger user");
    try {
      await client.unsafe(
        "update stock_movements set created_at = '2025-11-01T10:00:00Z'",
      );
    } finally {
      await client.unsafe("alter table stock_movements enable trigger user");
    }
    expect((await accounting.sync()).failed).toEqual([]);
    const [entry] = await db
      .select()
      .from(schema.journalEntries)
      .where(eq(schema.journalEntries.sourceType, "stock"));
    expect(entry?.entryDate).toBe("2026-01-01");
  });
});
