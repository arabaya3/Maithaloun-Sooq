import { isDebitNormal, isProfitAndLoss, type AccountType } from "./accounts";
import {
  buildEntry,
  closingSourceTypes,
  signedLine,
  type DraftLine,
  type JournalDraft,
  type PartyType,
  type SourceType,
} from "./journal";

// Every report is computed from posted journal lines only, so the figures always tie out.

export interface LedgerAccount {
  id: string;
  key: string | null;
  code: string;
  nameAr: string;
  type: AccountType;
}

export interface PostedLine {
  entryId: string;
  entryNo: number;
  date: string;
  sourceType: SourceType;
  sourceId: string;
  description: string;
  accountId: string;
  debitAgorot: number;
  creditAgorot: number;
  partyType: PartyType | null;
  partyId: string | null;
}

export interface Period {
  from: string;
  to: string;
}

/** Balance in the account's own direction: assets and expenses grow with debits, the rest with credits. */
export function normalBalance(
  type: AccountType,
  debitAgorot: number,
  creditAgorot: number,
): number {
  return isDebitNormal(type)
    ? debitAgorot - creditAgorot
    : creditAgorot - debitAgorot;
}

function sumBy(
  lines: readonly PostedLine[],
  include: (line: PostedLine) => boolean,
): Map<string, { debit: number; credit: number }> {
  const map = new Map<string, { debit: number; credit: number }>();
  for (const line of lines) {
    if (!include(line)) continue;
    const row = map.get(line.accountId) ?? { debit: 0, credit: 0 };
    row.debit += line.debitAgorot;
    row.credit += line.creditAgorot;
    map.set(line.accountId, row);
  }
  return map;
}

const byCode = (a: LedgerAccount, b: LedgerAccount) =>
  a.code.localeCompare(b.code);

// ---- Trial balance ----

export interface TrialBalanceRow {
  account: LedgerAccount;
  openingDebitAgorot: number;
  openingCreditAgorot: number;
  periodDebitAgorot: number;
  periodCreditAgorot: number;
  closingDebitAgorot: number;
  closingCreditAgorot: number;
}

export interface TrialBalance {
  rows: TrialBalanceRow[];
  totals: Omit<TrialBalanceRow, "account">;
  balanced: boolean;
}

const debitCreditOf = (net: number) => ({
  debit: net > 0 ? net : 0,
  credit: net < 0 ? -net : 0,
});

export function trialBalance(
  accounts: readonly LedgerAccount[],
  lines: readonly PostedLine[],
  period: Period,
): TrialBalance {
  const opening = sumBy(lines, (line) => line.date < period.from);
  const during = sumBy(
    lines,
    (line) => line.date >= period.from && line.date <= period.to,
  );
  const rows: TrialBalanceRow[] = [];
  for (const account of [...accounts].sort(byCode)) {
    const o = opening.get(account.id) ?? { debit: 0, credit: 0 };
    const p = during.get(account.id) ?? { debit: 0, credit: 0 };
    if (!o.debit && !o.credit && !p.debit && !p.credit) continue;
    const openingNet = debitCreditOf(o.debit - o.credit);
    const closingNet = debitCreditOf(o.debit - o.credit + p.debit - p.credit);
    rows.push({
      account,
      openingDebitAgorot: openingNet.debit,
      openingCreditAgorot: openingNet.credit,
      periodDebitAgorot: p.debit,
      periodCreditAgorot: p.credit,
      closingDebitAgorot: closingNet.debit,
      closingCreditAgorot: closingNet.credit,
    });
  }
  const sum = rows.reduce(
    (total, row) => ({
      openingDebitAgorot: total.openingDebitAgorot + row.openingDebitAgorot,
      openingCreditAgorot: total.openingCreditAgorot + row.openingCreditAgorot,
      periodDebitAgorot: total.periodDebitAgorot + row.periodDebitAgorot,
      periodCreditAgorot: total.periodCreditAgorot + row.periodCreditAgorot,
      closingDebitAgorot: total.closingDebitAgorot + row.closingDebitAgorot,
      closingCreditAgorot: total.closingCreditAgorot + row.closingCreditAgorot,
    }),
    {
      openingDebitAgorot: 0,
      openingCreditAgorot: 0,
      periodDebitAgorot: 0,
      periodCreditAgorot: 0,
      closingDebitAgorot: 0,
      closingCreditAgorot: 0,
    },
  );
  return {
    rows,
    totals: sum,
    balanced:
      sum.periodDebitAgorot === sum.periodCreditAgorot &&
      sum.closingDebitAgorot === sum.closingCreditAgorot &&
      sum.openingDebitAgorot === sum.openingCreditAgorot,
  };
}

// ---- Income statement ----

export interface AmountRow {
  account: LedgerAccount;
  amountAgorot: number;
}

export interface IncomeStatement {
  revenue: AmountRow[];
  netRevenueAgorot: number;
  costOfSales: AmountRow[];
  costOfSalesAgorot: number;
  grossProfitAgorot: number;
  expenses: AmountRow[];
  expensesAgorot: number;
  netProfitAgorot: number;
}

const costOfSalesKeys = new Set([
  "cogs",
  "shrinkage",
  "damage",
  "purchase_variance",
]);

export function incomeStatement(
  accounts: readonly LedgerAccount[],
  lines: readonly PostedLine[],
  period: Period,
): IncomeStatement {
  const sums = sumBy(
    lines,
    (line) =>
      line.date >= period.from &&
      line.date <= period.to &&
      !closingSourceTypes.includes(line.sourceType),
  );
  const rowsOf = (filter: (account: LedgerAccount) => boolean) =>
    [...accounts]
      .sort(byCode)
      .filter(filter)
      .map((account) => {
        const s = sums.get(account.id) ?? { debit: 0, credit: 0 };
        return {
          account,
          amountAgorot: normalBalance(account.type, s.debit, s.credit),
        };
      })
      .filter((row) => row.amountAgorot !== 0);
  const revenue = rowsOf((account) => account.type === "revenue");
  const costOfSales = rowsOf(
    (account) =>
      account.type === "expense" && costOfSalesKeys.has(account.key ?? ""),
  );
  const expenses = rowsOf(
    (account) =>
      account.type === "expense" && !costOfSalesKeys.has(account.key ?? ""),
  );
  const total = (rows: AmountRow[]) =>
    rows.reduce((sum, row) => sum + row.amountAgorot, 0);
  const netRevenueAgorot = total(revenue);
  const costOfSalesAgorot = total(costOfSales);
  const expensesAgorot = total(expenses);
  return {
    revenue,
    netRevenueAgorot,
    costOfSales,
    costOfSalesAgorot,
    grossProfitAgorot: netRevenueAgorot - costOfSalesAgorot,
    expenses,
    expensesAgorot,
    netProfitAgorot: netRevenueAgorot - costOfSalesAgorot - expensesAgorot,
  };
}

// ---- Balance sheet ----

export interface BalanceSheet {
  asOf: string;
  assets: AmountRow[];
  assetsAgorot: number;
  liabilities: AmountRow[];
  liabilitiesAgorot: number;
  equity: AmountRow[];
  /** Profit not yet closed into retained earnings. */
  unclosedProfitAgorot: number;
  equityAgorot: number;
  /** Assets = liabilities + equity. */
  balanced: boolean;
}

export function balanceSheet(
  accounts: readonly LedgerAccount[],
  lines: readonly PostedLine[],
  asOf: string,
): BalanceSheet {
  const sums = sumBy(lines, (line) => line.date <= asOf);
  const balanceOf = (account: LedgerAccount) => {
    const s = sums.get(account.id) ?? { debit: 0, credit: 0 };
    return normalBalance(account.type, s.debit, s.credit);
  };
  const sorted = [...accounts].sort(byCode);
  const rowsOf = (type: AccountType) =>
    sorted
      .filter((account) => account.type === type)
      .map((account) => ({ account, amountAgorot: balanceOf(account) }))
      .filter((row) => row.amountAgorot !== 0);
  const total = (rows: AmountRow[]) =>
    rows.reduce((sum, row) => sum + row.amountAgorot, 0);
  const assets = rowsOf("asset");
  const liabilities = rowsOf("liability");
  const equity = rowsOf("equity");
  const unclosedProfitAgorot = sorted
    .filter((account) => isProfitAndLoss(account.type))
    .reduce(
      (sum, account) =>
        sum +
        (account.type === "revenue" ? balanceOf(account) : -balanceOf(account)),
      0,
    );
  const assetsAgorot = total(assets);
  const liabilitiesAgorot = total(liabilities);
  const equityAgorot = total(equity) + unclosedProfitAgorot;
  return {
    asOf,
    assets,
    assetsAgorot,
    liabilities,
    liabilitiesAgorot,
    equity,
    unclosedProfitAgorot,
    equityAgorot,
    balanced: assetsAgorot === liabilitiesAgorot + equityAgorot,
  };
}

// ---- Account ledger and party statements ----

export interface LedgerRow {
  entryId: string;
  entryNo: number;
  date: string;
  sourceType: SourceType;
  description: string;
  debitAgorot: number;
  creditAgorot: number;
  /** Running balance in the account's direction. */
  balanceAgorot: number;
}

export interface AccountLedger {
  openingAgorot: number;
  rows: LedgerRow[];
  periodDebitAgorot: number;
  periodCreditAgorot: number;
  closingAgorot: number;
}

const byPosting = (a: PostedLine, b: PostedLine) =>
  a.date.localeCompare(b.date) || a.entryNo - b.entryNo;

export function accountLedger(
  type: AccountType,
  lines: readonly PostedLine[],
  period: Period,
): AccountLedger {
  let balance = 0;
  const rows: LedgerRow[] = [];
  let periodDebitAgorot = 0;
  let periodCreditAgorot = 0;
  for (const line of [...lines].sort(byPosting)) {
    if (line.date > period.to) continue;
    const change = normalBalance(type, line.debitAgorot, line.creditAgorot);
    if (line.date < period.from) {
      balance += change;
      continue;
    }
    balance += change;
    periodDebitAgorot += line.debitAgorot;
    periodCreditAgorot += line.creditAgorot;
    rows.push({
      entryId: line.entryId,
      entryNo: line.entryNo,
      date: line.date,
      sourceType: line.sourceType,
      description: line.description,
      debitAgorot: line.debitAgorot,
      creditAgorot: line.creditAgorot,
      balanceAgorot: balance,
    });
  }
  const openingAgorot =
    balance - normalBalance(type, periodDebitAgorot, periodCreditAgorot);
  return {
    openingAgorot,
    rows,
    periodDebitAgorot,
    periodCreditAgorot,
    closingAgorot: balance,
  };
}

// ---- Year-end close ----

export interface YearRange {
  year: number;
  from: string;
  to: string;
}

export function fiscalYear(year: number): YearRange {
  return { year, from: `${year}-01-01`, to: `${year}-12-31` };
}

/**
 * Empties every revenue and expense account (as of the last day of the year) into retained earnings.
 * Returns null when the year had no profit-and-loss activity.
 */
export function closingEntry(
  accounts: readonly LedgerAccount[],
  lines: readonly PostedLine[],
  year: number,
  sourceId: string,
): JournalDraft | null {
  const range = fiscalYear(year);
  const sums = sumBy(lines, (line) => line.date <= range.to);
  const draftLines: DraftLine[] = [];
  let profit = 0;
  for (const account of [...accounts].sort(byCode)) {
    if (!isProfitAndLoss(account.type)) continue;
    const s = sums.get(account.id) ?? { debit: 0, credit: 0 };
    const net = s.debit - s.credit;
    if (net === 0) continue;
    // Credit a debit balance and debit a credit balance, leaving zero.
    draftLines.push(...signedLine(`account:${account.id}`, -net));
    profit -= net;
  }
  draftLines.push(...signedLine("retained_earnings", -profit));
  return buildEntry(
    {
      date: range.to,
      sourceType: "year_close",
      sourceId,
      description: `إقفال سنة ${year}: ترحيل ${profit >= 0 ? "الربح" : "الخسارة"} إلى الأرباح المحتجزة`,
    },
    draftLines,
  );
}

// ---- Export ----

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** CSV with a BOM so Excel opens Arabic text correctly. */
export function toCsv(
  rows: ReadonlyArray<ReadonlyArray<string | number>>,
): string {
  return `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

/** Agorot as a plain shekel number for spreadsheets (e.g. 1234 -> "12.34"). */
export function shekels(agorot: number): string {
  const sign = agorot < 0 ? "-" : "";
  const abs = Math.abs(agorot);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}
