import { describe, expect, it } from "vitest";

import { defaultAccounts, nextCustomExpenseCode } from "./accounts";
import {
  assertBalanced,
  buildEntry,
  includedVat,
  JournalError,
  reverseEntry,
  totals,
  type JournalDraft,
} from "./journal";
import {
  postCashMove,
  postCustomerAdjustment,
  postCustomerPayment,
  postDeliveredOrder,
  postPurchase,
  postSale,
  postSaleCancel,
  postStockChange,
  postSupplierLedger,
  VAT_OFF,
  type VatSetting,
} from "./posting-rules";
import {
  accountLedger,
  balanceSheet,
  closingEntry,
  incomeStatement,
  toCsv,
  trialBalance,
  shekels,
  type LedgerAccount,
  type PostedLine,
} from "./reports";

const accounts: LedgerAccount[] = defaultAccounts.map((account) => ({
  id: `id-${account.key}`,
  key: account.key,
  code: account.code,
  nameAr: account.nameAr,
  type: account.type,
}));

function accountId(ref: string): string {
  return ref.startsWith("account:") ? ref.slice(8) : `id-${ref}`;
}

/** A tiny in-memory book: posts drafts the way the service does. */
function book(drafts: Array<JournalDraft | null>): PostedLine[] {
  const lines: PostedLine[] = [];
  drafts.forEach((draft, index) => {
    if (!draft) return;
    assertBalanced(draft);
    for (const line of draft.lines) {
      lines.push({
        entryId: `e${index}`,
        entryNo: index + 1,
        date: draft.date,
        sourceType: draft.sourceType,
        sourceId: draft.sourceId,
        description: draft.description,
        accountId: accountId(line.account),
        debitAgorot: line.debitAgorot,
        creditAgorot: line.creditAgorot,
        partyType: line.party?.type ?? null,
        partyId: line.party?.id ?? null,
      });
    }
  });
  return lines;
}

function amountOf(draft: JournalDraft | null, account: string): number {
  return (draft?.lines ?? [])
    .filter((line) => line.account === account)
    .reduce((sum, line) => sum + line.debitAgorot - line.creditAgorot, 0);
}

describe("journal", () => {
  it("rejects unbalanced and one-line entries", () => {
    expect(() =>
      assertBalanced({
        lines: [
          { account: "cash", debitAgorot: 100, creditAgorot: 0 },
          { account: "sales", debitAgorot: 0, creditAgorot: 90 },
        ],
      }),
    ).toThrow(JournalError);
    expect(() =>
      assertBalanced({
        lines: [{ account: "cash", debitAgorot: 100, creditAgorot: 0 }],
      }),
    ).toThrow(JournalError);
    expect(() =>
      assertBalanced({
        lines: [
          { account: "cash", debitAgorot: 1.5, creditAgorot: 0 },
          { account: "sales", debitAgorot: 0, creditAgorot: 1.5 },
        ],
      }),
    ).toThrow(JournalError);
  });

  it("returns null when nothing moves and merges lines on one account", () => {
    const header = {
      date: "2026-01-01",
      sourceType: "manual" as const,
      sourceId: "x",
      description: "x",
    };
    expect(buildEntry(header, [])).toBeNull();
    const merged = buildEntry(header, [
      { account: "cash", debitAgorot: 100, creditAgorot: 0 },
      { account: "cash", debitAgorot: 0, creditAgorot: 40 },
      { account: "sales", debitAgorot: 0, creditAgorot: 60 },
    ]);
    expect(merged?.lines).toHaveLength(2);
    expect(amountOf(merged, "cash")).toBe(60);
  });

  it("reverses an entry exactly", () => {
    const original = postCashMove({
      id: "m1",
      date: "2026-01-05",
      kind: "expense",
      amountAgorot: 2500,
      expenseAccount: "rent",
      note: null,
    })!;
    const reversed = reverseEntry(original, {
      date: "2026-01-06",
      sourceType: "reversal",
      sourceId: "m1",
    });
    const both = book([original, reversed]);
    const net = new Map<string, number>();
    for (const line of both) {
      net.set(
        line.accountId,
        (net.get(line.accountId) ?? 0) + line.debitAgorot - line.creditAgorot,
      );
    }
    expect([...net.values()].every((value) => value === 0)).toBe(true);
  });

  it("extracts VAT from inclusive amounts", () => {
    expect(includedVat(11_600, 1600)).toBe(1600);
    expect(includedVat(-11_600, 1600)).toBe(-1600);
    expect(includedVat(1000, 0)).toBe(0);
  });

  it("gives custom expense categories the next free code", () => {
    expect(nextCustomExpenseCode(["6100", "6101"])).toBe("6102");
  });
});

describe("posting rules", () => {
  it("posts a credit sale with discount and cost of goods", () => {
    const draft = postSale(
      {
        id: "s1",
        invoiceNumber: 7,
        date: "2026-03-02",
        customerId: "c1",
        subtotalAgorot: 20_000,
        discountAgorot: 1_000,
        totalAgorot: 19_000,
        stockValueOutAgorot: 12_000,
      },
      VAT_OFF,
    );
    expect(amountOf(draft, "receivables")).toBe(19_000);
    expect(amountOf(draft, "sales")).toBe(-20_000);
    expect(amountOf(draft, "sales_discounts")).toBe(1_000);
    expect(amountOf(draft, "cogs")).toBe(12_000);
    expect(amountOf(draft, "inventory")).toBe(-12_000);
    expect(
      draft?.lines.find((l) => l.account === "receivables")?.party,
    ).toEqual({ type: "customer", id: "c1" });
  });

  it("splits VAT only when it is turned on and the document is in range", () => {
    const vat: VatSetting = {
      enabled: true,
      rateBasisPoints: 1600,
      from: "2026-06-01",
    };
    const fact = {
      id: "s",
      invoiceNumber: 1,
      customerId: null,
      subtotalAgorot: 11_600,
      discountAgorot: 0,
      totalAgorot: 11_600,
      stockValueOutAgorot: 0,
    };
    const before = postSale({ ...fact, date: "2026-05-31" }, vat);
    const after = postSale({ ...fact, date: "2026-06-01" }, vat);
    expect(amountOf(before, "vat_output")).toBe(0);
    expect(amountOf(after, "vat_output")).toBe(-1_600);
    expect(amountOf(after, "sales")).toBe(-10_000);
  });

  it("posts purchase differences to the variance account", () => {
    const draft = postPurchase(
      {
        id: "p",
        date: "2026-03-01",
        supplierId: "s1",
        reference: "A-1",
        totalAgorot: 10_500,
        taxAgorot: null,
        stockValueInAgorot: 10_000,
      },
      VAT_OFF,
    );
    expect(amountOf(draft, "inventory")).toBe(10_000);
    expect(amountOf(draft, "purchase_variance")).toBe(500);
    expect(amountOf(draft, "payables")).toBe(-10_500);
  });

  it("posts supplier payments and corrections", () => {
    const payment = postSupplierLedger({
      id: "l1",
      date: "2026-03-01",
      supplierId: "s1",
      type: "payment",
      amountAgorot: -4_000,
      note: null,
    });
    expect(payment?.sourceType).toBe("supplier_payment");
    expect(amountOf(payment, "payables")).toBe(4_000);
    expect(amountOf(payment, "cash")).toBe(-4_000);
    const correction = postSupplierLedger({
      id: "l2",
      date: "2026-03-01",
      supplierId: "s1",
      type: "correction",
      amountAgorot: 2_000,
      note: "رصيد قديم",
    });
    expect(amountOf(correction, "payables")).toBe(-2_000);
    expect(amountOf(correction, "opening_balances")).toBe(2_000);
  });

  it("maps stock reasons to the right accounts", () => {
    const damaged = postStockChange({
      id: "m",
      date: "2026-03-01",
      reason: "damaged",
      valueDeltaAgorot: -900,
      productName: "كلور",
    });
    expect(amountOf(damaged, "damage")).toBe(900);
    const opening = postStockChange({
      id: "m2",
      date: "2026-03-01",
      reason: "opening_balance",
      valueDeltaAgorot: 5_000,
      productName: null,
    });
    expect(amountOf(opening, "opening_balances")).toBe(-5_000);
    const zero = postStockChange({
      id: "m3",
      date: "2026-03-01",
      reason: "correction",
      valueDeltaAgorot: 0,
      productName: null,
    });
    expect(zero).toBeNull();
  });

  it("refuses non-positive manual amounts", () => {
    expect(
      postCashMove({
        id: "x",
        date: "2026-01-01",
        kind: "expense",
        amountAgorot: 0,
        note: null,
      }),
    ).toBeNull();
  });
});

describe("a worked month ties out", () => {
  const month = { from: "2026-03-01", to: "2026-03-31" };
  const drafts = [
    postCashMove({
      id: "dep",
      date: "2026-03-01",
      kind: "owner_deposit",
      amountAgorot: 100_000,
      note: null,
    }),
    postStockChange({
      id: "open",
      date: "2026-03-01",
      reason: "opening_balance",
      valueDeltaAgorot: 50_000,
      productName: null,
    }),
    postPurchase(
      {
        id: "p1",
        date: "2026-03-02",
        supplierId: "sup",
        reference: "100",
        totalAgorot: 30_000,
        taxAgorot: null,
        stockValueInAgorot: 30_000,
      },
      VAT_OFF,
    ),
    postSupplierLedger({
      id: "sp1",
      date: "2026-03-02",
      supplierId: "sup",
      type: "payment",
      amountAgorot: -10_000,
      note: null,
    }),
    postSale(
      {
        id: "s1",
        invoiceNumber: 1,
        date: "2026-03-03",
        customerId: "cus",
        subtotalAgorot: 20_000,
        discountAgorot: 1_000,
        totalAgorot: 19_000,
        stockValueOutAgorot: 12_000,
      },
      VAT_OFF,
    ),
    postCustomerPayment({
      id: "cp1",
      date: "2026-03-03",
      customerId: "cus",
      amountAgorot: 5_000,
      invoiceNumber: 1,
    }),
    postSale(
      {
        id: "s2",
        invoiceNumber: 2,
        date: "2026-03-04",
        customerId: null,
        subtotalAgorot: 5_000,
        discountAgorot: 0,
        totalAgorot: 5_000,
        stockValueOutAgorot: 3_000,
      },
      VAT_OFF,
    ),
    postCustomerPayment({
      id: "cp2",
      date: "2026-03-04",
      customerId: null,
      amountAgorot: 5_000,
      invoiceNumber: 2,
    }),
    postDeliveredOrder(
      {
        id: "o1",
        reference: "MS-1",
        date: "2026-03-05",
        itemsSubtotalAgorot: 8_000,
        deliveryFeeAgorot: 500,
        stockValueOutAgorot: 5_000,
      },
      VAT_OFF,
    ),
    postCustomerPayment({
      id: "cp3",
      date: "2026-03-06",
      customerId: "cus",
      amountAgorot: 4_000,
      invoiceNumber: null,
    }),
    postSaleCancel(
      {
        id: "s2",
        invoiceNumber: 2,
        date: "2026-03-07",
        customerId: null,
        totalAgorot: 5_000,
        stockValueBackAgorot: 3_000,
      },
      VAT_OFF,
      "2026-03-04",
    ),
    postCustomerPayment({
      id: "cp4",
      date: "2026-03-07",
      customerId: null,
      amountAgorot: -5_000,
      invoiceNumber: 2,
    }),
    postStockChange({
      id: "dmg",
      date: "2026-03-08",
      reason: "damaged",
      valueDeltaAgorot: -1_000,
      productName: null,
    }),
    postStockChange({
      id: "cnt",
      date: "2026-03-08",
      reason: "correction",
      valueDeltaAgorot: 200,
      productName: null,
    }),
    postCashMove({
      id: "rent",
      date: "2026-03-09",
      kind: "expense",
      amountAgorot: 15_000,
      expenseAccount: "rent",
      note: "إيجار آذار",
    }),
    postCashMove({
      id: "elec",
      date: "2026-03-09",
      kind: "expense",
      amountAgorot: 2_000,
      expenseAccount: "utilities",
      note: null,
    }),
    postCashMove({
      id: "draw",
      date: "2026-03-10",
      kind: "owner_withdrawal",
      amountAgorot: 3_000,
      note: null,
    }),
    postPurchase(
      {
        id: "p2",
        date: "2026-03-11",
        supplierId: "sup",
        reference: "101",
        totalAgorot: 10_500,
        taxAgorot: null,
        stockValueInAgorot: 10_000,
      },
      VAT_OFF,
    ),
    postCustomerAdjustment({
      id: "adj",
      date: "2026-03-12",
      partyId: "cus",
      amountAgorot: 0,
      note: null,
    }),
  ];
  const lines = book(drafts);
  const find = (key: string) =>
    accounts.find((account) => account.key === key)!;

  it("profit and loss", () => {
    const pnl = incomeStatement(accounts, lines, month);
    expect(pnl.netRevenueAgorot).toBe(27_500);
    expect(pnl.costOfSalesAgorot).toBe(18_300);
    expect(pnl.grossProfitAgorot).toBe(9_200);
    expect(pnl.expensesAgorot).toBe(17_000);
    expect(pnl.netProfitAgorot).toBe(-7_800);
  });

  it("balance sheet: assets = liabilities + equity", () => {
    const sheet = balanceSheet(accounts, lines, month.to);
    const amount = (key: string) =>
      [...sheet.assets, ...sheet.liabilities, ...sheet.equity].find(
        (row) => row.account.key === key,
      )?.amountAgorot ?? 0;
    expect(amount("cash")).toBe(87_500);
    expect(amount("receivables")).toBe(10_000);
    expect(amount("inventory")).toBe(72_200);
    expect(sheet.assetsAgorot).toBe(169_700);
    expect(sheet.liabilitiesAgorot).toBe(30_500);
    expect(sheet.unclosedProfitAgorot).toBe(-7_800);
    expect(sheet.equityAgorot).toBe(139_200);
    expect(sheet.balanced).toBe(true);
  });

  it("trial balance balances", () => {
    const trial = trialBalance(accounts, lines, month);
    expect(trial.balanced).toBe(true);
    expect(trial.totals.periodDebitAgorot).toBe(
      totals(drafts.flatMap((draft) => draft?.lines ?? [])).debitAgorot,
    );
  });

  it("customer statement and cash ledger", () => {
    const receivableId = find("receivables").id;
    const statement = accountLedger(
      "asset",
      lines.filter(
        (line) => line.accountId === receivableId && line.partyId === "cus",
      ),
      month,
    );
    expect(statement.rows.map((row) => row.balanceAgorot)).toEqual([
      19_000, 14_000, 10_000,
    ]);
    const cash = accountLedger(
      "asset",
      lines.filter((line) => line.accountId === find("cash").id),
      { from: "2026-03-05", to: month.to },
    );
    expect(cash.openingAgorot).toBe(100_000 - 10_000 + 5_000 + 5_000);
    expect(cash.closingAgorot).toBe(87_500);
  });

  it("year-end close empties profit and loss into retained earnings", () => {
    const close = closingEntry(accounts, lines, 2026, "close:2026:1");
    expect(close).not.toBeNull();
    expect(amountOf(close, "retained_earnings")).toBe(7_800);
    const after = [
      ...lines,
      ...book([close]).map((line) => ({
        ...line,
        entryId: "close",
        entryNo: 999,
      })),
    ];
    const sheet = balanceSheet(accounts, after, "2026-12-31");
    expect(sheet.unclosedProfitAgorot).toBe(0);
    expect(sheet.balanced).toBe(true);
    expect(sheet.equityAgorot).toBe(139_200);
    // Profit for the year still reads correctly: closing entries are left out of P&L.
    expect(
      incomeStatement(accounts, after, { from: "2026-01-01", to: "2026-12-31" })
        .netProfitAgorot,
    ).toBe(-7_800);
    // Next year opens with balance-sheet accounts only.
    const nextYear = trialBalance(accounts, after, {
      from: "2027-01-01",
      to: "2027-12-31",
    });
    expect(
      nextYear.rows.filter(
        (row) =>
          (row.account.type === "revenue" || row.account.type === "expense") &&
          (row.openingDebitAgorot || row.openingCreditAgorot),
      ),
    ).toEqual([]);
    expect(nextYear.balanced).toBe(true);
  });

  it("exports CSV that Excel reads", () => {
    const csv = toCsv([
      ["الحساب", "المبلغ"],
      ['نص, "مقتبس"', shekels(-1234)],
    ]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain('"نص, ""مقتبس"""');
    expect(csv).toContain("-12.34");
  });
});

describe("report periods", () => {
  it("resolves presets from a store date", async () => {
    const { resolveAccountingPeriod } = await import("./period");
    expect(resolveAccountingPeriod({}, "2026-02-10").period).toEqual({
      from: "2026-02-01",
      to: "2026-02-28",
    });
    expect(
      resolveAccountingPeriod({ period: "last_month" }, "2026-01-10").period,
    ).toEqual({ from: "2025-12-01", to: "2025-12-31" });
    expect(
      resolveAccountingPeriod(
        { period: "custom", from: "2026-05-09", to: "2026-05-01" },
        "2026-06-01",
      ).period,
    ).toEqual({ from: "2026-05-01", to: "2026-05-09" });
  });
});
