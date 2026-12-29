import type { StockMovementReason } from "@/features/inventory/domain/stock-constants";

import type { SystemAccountKey } from "./accounts";
import {
  buildEntry,
  credit,
  debit,
  includedVat,
  signedLine,
  type JournalDraft,
  type Party,
} from "./journal";

// Pure rules: one source document in, one balanced entry out (or null when it moves no money).
// Inventory always moves by the value the stock ledger recorded, so the books and the stock value agree.

export interface VatSetting {
  enabled: boolean;
  rateBasisPoints: number;
  /** VAT applies to documents dated on or after this day. */
  from: string | null;
}

export const VAT_OFF: VatSetting = {
  enabled: false,
  rateBasisPoints: 0,
  from: null,
};

function vatRate(vat: VatSetting, date: string): number {
  return vat.enabled && vat.from !== null && date >= vat.from
    ? vat.rateBasisPoints
    : 0;
}

const customer = (id: string | null): Party | null =>
  id ? { type: "customer", id } : null;
const supplier = (id: string): Party => ({ type: "supplier", id });

export interface SaleFact {
  id: string;
  invoiceNumber: number;
  date: string;
  customerId: string | null;
  subtotalAgorot: number;
  discountAgorot: number;
  totalAgorot: number;
  /** Stock value that left for this invoice (positive). */
  stockValueOutAgorot: number;
}

/** A shop sale: the invoice is owed by the customer (a walk-in sale is settled by its cash payment). */
export function postSale(fact: SaleFact, vat: VatSetting): JournalDraft | null {
  const tax = includedVat(fact.totalAgorot, vatRate(vat, fact.date));
  const party = customer(fact.customerId);
  return buildEntry(
    {
      date: fact.date,
      sourceType: "sale",
      sourceId: fact.id,
      description: `فاتورة بيع رقم ${fact.invoiceNumber}`,
    },
    [
      ...debit("receivables", fact.totalAgorot, party),
      ...debit("sales_discounts", fact.discountAgorot),
      ...credit("sales", fact.subtotalAgorot - tax),
      ...credit("vat_output", tax),
      ...debit("cogs", fact.stockValueOutAgorot),
      ...credit("inventory", fact.stockValueOutAgorot),
    ],
  );
}

export interface SaleCancelFact {
  id: string;
  invoiceNumber: number;
  date: string;
  customerId: string | null;
  totalAgorot: number;
  /** Stock value that came back on cancellation (positive). */
  stockValueBackAgorot: number;
}

export function postSaleCancel(
  fact: SaleCancelFact,
  vat: VatSetting,
  /** The original invoice date decides whether VAT was charged. */
  saleDate: string,
): JournalDraft | null {
  const tax = includedVat(fact.totalAgorot, vatRate(vat, saleDate));
  return buildEntry(
    {
      date: fact.date,
      sourceType: "sale_cancel",
      sourceId: fact.id,
      description: `إلغاء فاتورة بيع رقم ${fact.invoiceNumber}`,
    },
    [
      ...debit("sales_returns", fact.totalAgorot - tax),
      ...debit("vat_output", tax),
      ...credit("receivables", fact.totalAgorot, customer(fact.customerId)),
      ...debit("inventory", fact.stockValueBackAgorot),
      ...credit("cogs", fact.stockValueBackAgorot),
    ],
  );
}

export interface CustomerPaymentFact {
  id: string;
  date: string;
  customerId: string | null;
  /** Positive money received; negative a refund or a reversed payment. */
  amountAgorot: number;
  invoiceNumber: number | null;
}

export function postCustomerPayment(
  fact: CustomerPaymentFact,
): JournalDraft | null {
  const party = customer(fact.customerId);
  const refund = fact.amountAgorot < 0;
  const about = fact.invoiceNumber ? ` (فاتورة ${fact.invoiceNumber})` : "";
  return buildEntry(
    {
      date: fact.date,
      sourceType: "customer_payment",
      sourceId: fact.id,
      description: `${refund ? "إرجاع مبلغ لزبون" : "قبض من زبون"}${about}`,
    },
    [
      ...signedLine("cash", fact.amountAgorot),
      ...signedLine("receivables", -fact.amountAgorot, party),
    ],
  );
}

export interface PartyAdjustmentFact {
  id: string;
  date: string;
  partyId: string;
  /** Signed as in the party's own ledger: positive raises what the party owes / is owed. */
  amountAgorot: number;
  note: string | null;
}

/** Opening debts, merges and corrections on a customer's balance. */
export function postCustomerAdjustment(
  fact: PartyAdjustmentFact,
): JournalDraft | null {
  return buildEntry(
    {
      date: fact.date,
      sourceType: "customer_adjustment",
      sourceId: fact.id,
      description: (fact.note ?? "تسوية رصيد زبون").slice(0, 240),
    },
    [
      ...signedLine("receivables", fact.amountAgorot, customer(fact.partyId)),
      ...signedLine("opening_balances", -fact.amountAgorot),
    ],
  );
}

export interface PurchaseFact {
  id: string;
  date: string;
  supplierId: string;
  reference: string | null;
  totalAgorot: number;
  taxAgorot: number | null;
  /** Stock value the receipt added (positive). */
  stockValueInAgorot: number;
}

/** A supplier invoice: the whole total is owed to the supplier; what it paid is a separate payment. */
export function postPurchase(
  fact: PurchaseFact,
  vat: VatSetting,
): JournalDraft | null {
  const inputVat =
    vatRate(vat, fact.date) > 0 && fact.taxAgorot ? fact.taxAgorot : 0;
  const variance = fact.totalAgorot - fact.stockValueInAgorot - inputVat;
  return buildEntry(
    {
      date: fact.date,
      sourceType: "purchase",
      sourceId: fact.id,
      description: fact.reference
        ? `فاتورة شراء ${fact.reference}`
        : "فاتورة شراء",
    },
    [
      ...debit("inventory", fact.stockValueInAgorot),
      ...debit("vat_input", inputVat),
      ...signedLine("purchase_variance", variance),
      ...credit("payables", fact.totalAgorot, supplier(fact.supplierId)),
    ],
  );
}

export interface SupplierLedgerFact {
  id: string;
  date: string;
  supplierId: string;
  type: "payment" | "correction";
  /** Signed as in the supplier ledger: negative lowers what the shop owes. */
  amountAgorot: number;
  note: string | null;
}

export function postSupplierLedger(
  fact: SupplierLedgerFact,
): JournalDraft | null {
  const party = supplier(fact.supplierId);
  const counter: SystemAccountKey =
    fact.type === "payment" ? "cash" : "opening_balances";
  return buildEntry(
    {
      date: fact.date,
      sourceType:
        fact.type === "payment" ? "supplier_payment" : "supplier_adjustment",
      sourceId: fact.id,
      description: (
        fact.note ??
        (fact.type === "payment" ? "دفعة لمورد" : "تسوية رصيد مورد")
      ).slice(0, 240),
    },
    [
      // A payment (negative) debits payables and credits the cash box.
      ...signedLine("payables", -fact.amountAgorot, party),
      ...signedLine(counter, fact.amountAgorot),
    ],
  );
}

export interface OrderFact {
  id: string;
  reference: string;
  date: string;
  itemsSubtotalAgorot: number;
  deliveryFeeAgorot: number;
  stockValueOutAgorot: number;
}

/** A delivered storefront order, paid in cash on delivery. */
export function postDeliveredOrder(
  fact: OrderFact,
  vat: VatSetting,
): JournalDraft | null {
  const rate = vatRate(vat, fact.date);
  const itemsTax = includedVat(fact.itemsSubtotalAgorot, rate);
  const feeTax = includedVat(fact.deliveryFeeAgorot, rate);
  return buildEntry(
    {
      date: fact.date,
      sourceType: "order",
      sourceId: fact.id,
      description: `طلب ${fact.reference} (دفع عند التسليم)`,
    },
    [
      ...debit("cash", fact.itemsSubtotalAgorot + fact.deliveryFeeAgorot),
      ...credit("sales", fact.itemsSubtotalAgorot - itemsTax),
      ...credit("delivery_income", fact.deliveryFeeAgorot - feeTax),
      ...credit("vat_output", itemsTax + feeTax),
      ...debit("cogs", fact.stockValueOutAgorot),
      ...credit("inventory", fact.stockValueOutAgorot),
    ],
  );
}

export interface StockFact {
  id: string;
  date: string;
  reason: StockMovementReason;
  /** Signed change in stock value. */
  valueDeltaAgorot: number;
  productName: string | null;
}

const stockCounterAccount: Partial<
  Record<StockMovementReason, SystemAccountKey>
> = {
  opening_balance: "opening_balances",
  correction: "shrinkage",
  damaged: "damage",
  expired: "damage",
  customer_return: "cogs",
  supplier_return: "purchase_variance",
  manual_sale: "cogs",
  order_fulfillment: "cogs",
};

const stockReasonText: Partial<Record<StockMovementReason, string>> = {
  opening_balance: "رصيد مخزون افتتاحي",
  correction: "تصحيح جرد",
  damaged: "بضاعة تالفة",
  expired: "بضاعة منتهية الصلاحية",
  customer_return: "مرتجع من زبون",
  supplier_return: "مرتجع لمورد",
};

/** A stock change outside a sale, purchase or order: counts, damage, opening stock. */
export function postStockChange(fact: StockFact): JournalDraft | null {
  const counter = stockCounterAccount[fact.reason] ?? "shrinkage";
  const what = stockReasonText[fact.reason] ?? "حركة مخزون";
  return buildEntry(
    {
      date: fact.date,
      sourceType: "stock",
      sourceId: fact.id,
      description: (fact.productName
        ? `${what}: ${fact.productName}`
        : what
      ).slice(0, 240),
    },
    [
      ...signedLine("inventory", fact.valueDeltaAgorot),
      ...signedLine(counter, -fact.valueDeltaAgorot),
    ],
  );
}

// ---- Entries the owner records by hand ----

export const cashMoveKinds = [
  "expense",
  "owner_deposit",
  "owner_withdrawal",
  "other_income",
  "to_bank",
  "from_bank",
] as const;
export type CashMoveKind = (typeof cashMoveKinds)[number];

export const cashMoveLabels: Record<CashMoveKind, string> = {
  expense: "مصروف",
  owner_deposit: "إيداع من المالك في الصندوق",
  owner_withdrawal: "سحب المالك من الصندوق",
  other_income: "دخل آخر",
  to_bank: "إيداع من الصندوق في البنك",
  from_bank: "سحب من البنك إلى الصندوق",
};

export interface CashMoveInput {
  id: string;
  date: string;
  kind: CashMoveKind;
  amountAgorot: number;
  /** For an expense: the category account. */
  expenseAccount?: `account:${string}` | SystemAccountKey | null;
  /** Expenses may be paid from the bank instead of the cash box. */
  paidFrom?: "cash" | "bank";
  note: string | null;
}

export function postCashMove(input: CashMoveInput): JournalDraft | null {
  if (!Number.isSafeInteger(input.amountAgorot) || input.amountAgorot <= 0) {
    return null;
  }
  const amount = input.amountAgorot;
  const from = input.paidFrom ?? "cash";
  const pairs: Record<CashMoveKind, [debit: string, credit: string]> = {
    expense: [input.expenseAccount ?? "other_expense", from],
    owner_deposit: ["cash", "owner_capital"],
    owner_withdrawal: ["owner_drawings", "cash"],
    other_income: ["cash", "other_income"],
    to_bank: ["bank", "cash"],
    from_bank: ["cash", "bank"],
  };
  const [debitAccount, creditAccount] = pairs[input.kind];
  const label = cashMoveLabels[input.kind];
  return buildEntry(
    {
      date: input.date,
      sourceType: "manual",
      sourceId: input.id,
      description: (input.note ? `${label}: ${input.note}` : label).slice(
        0,
        240,
      ),
    },
    [
      ...debit(debitAccount as SystemAccountKey, amount),
      ...credit(creditAccount as SystemAccountKey, amount),
    ],
  );
}
