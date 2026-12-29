// The default chart of accounts. Posting rules refer to accounts by key, never by name or code.

export const accountTypes = [
  "asset",
  "liability",
  "equity",
  "revenue",
  "expense",
] as const;
export type AccountType = (typeof accountTypes)[number];

export const accountTypeLabels: Record<AccountType, string> = {
  asset: "أصول",
  liability: "التزامات",
  equity: "حقوق المالك",
  revenue: "إيرادات",
  expense: "مصاريف",
};

export interface DefaultAccount {
  key: SystemAccountKey;
  code: string;
  nameAr: string;
  type: AccountType;
}

export const defaultAccounts = [
  { key: "cash", code: "1000", nameAr: "الصندوق", type: "asset" },
  { key: "bank", code: "1010", nameAr: "البنك", type: "asset" },
  { key: "receivables", code: "1100", nameAr: "ذمم الزبائن", type: "asset" },
  { key: "inventory", code: "1200", nameAr: "المخزون", type: "asset" },
  { key: "vat_input", code: "1300", nameAr: "ضريبة المشتريات", type: "asset" },
  {
    key: "payables",
    code: "2000",
    nameAr: "ذمم الموردين",
    type: "liability",
  },
  {
    key: "vat_output",
    code: "2100",
    nameAr: "ضريبة المبيعات المستحقة",
    type: "liability",
  },
  {
    key: "owner_capital",
    code: "3000",
    nameAr: "رأس مال المالك",
    type: "equity",
  },
  {
    key: "owner_drawings",
    code: "3100",
    nameAr: "مسحوبات المالك",
    type: "equity",
  },
  {
    key: "retained_earnings",
    code: "3200",
    nameAr: "الأرباح المحتجزة",
    type: "equity",
  },
  {
    key: "opening_balances",
    code: "3300",
    nameAr: "أرصدة افتتاحية وتسويات",
    type: "equity",
  },
  { key: "sales", code: "4000", nameAr: "المبيعات", type: "revenue" },
  {
    key: "sales_returns",
    code: "4010",
    nameAr: "مرتجعات المبيعات",
    type: "revenue",
  },
  {
    key: "sales_discounts",
    code: "4020",
    nameAr: "خصومات المبيعات",
    type: "revenue",
  },
  {
    key: "delivery_income",
    code: "4100",
    nameAr: "إيراد التوصيل",
    type: "revenue",
  },
  {
    key: "other_income",
    code: "4200",
    nameAr: "إيرادات أخرى",
    type: "revenue",
  },
  {
    key: "cogs",
    code: "5000",
    nameAr: "تكلفة البضاعة المباعة",
    type: "expense",
  },
  { key: "shrinkage", code: "5100", nameAr: "فروقات الجرد", type: "expense" },
  {
    key: "damage",
    code: "5110",
    nameAr: "تالف ومنتهي الصلاحية",
    type: "expense",
  },
  {
    key: "purchase_variance",
    code: "5120",
    nameAr: "فروقات المشتريات",
    type: "expense",
  },
  { key: "rent", code: "6000", nameAr: "إيجار", type: "expense" },
  {
    key: "utilities",
    code: "6010",
    nameAr: "كهرباء وماء",
    type: "expense",
  },
  { key: "transport", code: "6020", nameAr: "مواصلات ونقل", type: "expense" },
  { key: "salaries", code: "6030", nameAr: "رواتب وأجور", type: "expense" },
  {
    key: "telecom",
    code: "6040",
    nameAr: "اتصالات وإنترنت",
    type: "expense",
  },
  {
    key: "other_expense",
    code: "6090",
    nameAr: "مصاريف أخرى",
    type: "expense",
  },
] as const satisfies readonly {
  key: string;
  code: string;
  nameAr: string;
  type: AccountType;
}[];

export type SystemAccountKey = (typeof defaultAccounts)[number]["key"];

/** Expense categories the owner can pick when recording an expense (custom ones are added after these). */
export const defaultExpenseKeys: readonly SystemAccountKey[] = [
  "rent",
  "utilities",
  "transport",
  "salaries",
  "telecom",
  "other_expense",
];

/** Custom expense categories get codes from this range. */
export const CUSTOM_EXPENSE_CODE_START = 6100;
export const CUSTOM_EXPENSE_CODE_END = 6999;

/** Debit-normal accounts grow with debits; the others grow with credits. */
export function isDebitNormal(type: AccountType): boolean {
  return type === "asset" || type === "expense";
}

/** Profit-and-loss accounts are emptied into retained earnings at year end. */
export function isProfitAndLoss(type: AccountType): boolean {
  return type === "revenue" || type === "expense";
}

export function nextCustomExpenseCode(
  existingCodes: readonly string[],
): string {
  const used = new Set(existingCodes);
  for (
    let code = CUSTOM_EXPENSE_CODE_START;
    code <= CUSTOM_EXPENSE_CODE_END;
    code += 1
  ) {
    if (!used.has(String(code))) return String(code);
  }
  throw new Error("no_expense_codes_left");
}
