import type { SystemAccountKey } from "./accounts";

// A journal entry before it is stored. Amounts are integer agorot; each line is a debit or a credit, never both.

export type PartyType = "customer" | "supplier";

export interface Party {
  type: PartyType;
  id: string;
}

/** A system account key, or the id of an account the owner added (an expense category). */
export type AccountRef = SystemAccountKey | `account:${string}`;

export interface DraftLine {
  account: AccountRef;
  debitAgorot: number;
  creditAgorot: number;
  party?: Party | null;
  memo?: string | null;
}

export interface JournalDraft {
  /** Store-local date, YYYY-MM-DD. */
  date: string;
  sourceType: SourceType;
  sourceId: string;
  description: string;
  lines: DraftLine[];
  reversesEntryId?: string | null;
}

export const sourceTypes = [
  "sale",
  "sale_cancel",
  "customer_payment",
  "customer_adjustment",
  "purchase",
  "supplier_payment",
  "supplier_adjustment",
  "order",
  "stock",
  "manual",
  "reversal",
  "year_close",
  "year_reopen",
] as const;
export type SourceType = (typeof sourceTypes)[number];

export const sourceTypeLabels: Record<SourceType, string> = {
  sale: "فاتورة بيع",
  sale_cancel: "إلغاء فاتورة بيع",
  customer_payment: "دفعة زبون",
  customer_adjustment: "تسوية رصيد زبون",
  purchase: "فاتورة شراء",
  supplier_payment: "دفعة لمورد",
  supplier_adjustment: "تسوية رصيد مورد",
  order: "طلب من المتجر",
  stock: "حركة مخزون",
  manual: "قيد يدوي",
  reversal: "قيد عكسي",
  year_close: "إقفال السنة",
  year_reopen: "إعادة فتح السنة",
};

/** Closing entries move the year's profit to equity; profit reports leave them out. */
export const closingSourceTypes: readonly SourceType[] = [
  "year_close",
  "year_reopen",
];

export class JournalError extends Error {
  constructor(readonly code: "unbalanced" | "invalid_amount" | "empty") {
    super(code);
    this.name = "JournalError";
  }
}

/** One signed amount: positive is a debit, negative a credit. Zero amounts produce no line. */
export function signedLine(
  account: AccountRef,
  amountAgorot: number,
  party?: Party | null,
  memo?: string | null,
): DraftLine[] {
  if (amountAgorot === 0) return [];
  return [
    {
      account,
      debitAgorot: amountAgorot > 0 ? amountAgorot : 0,
      creditAgorot: amountAgorot < 0 ? -amountAgorot : 0,
      party: party ?? null,
      memo: memo ?? null,
    },
  ];
}

export function debit(
  account: AccountRef,
  amountAgorot: number,
  party?: Party | null,
): DraftLine[] {
  return signedLine(account, amountAgorot, party);
}

export function credit(
  account: AccountRef,
  amountAgorot: number,
  party?: Party | null,
): DraftLine[] {
  return signedLine(account, -amountAgorot, party);
}

export function totals(lines: readonly DraftLine[]): {
  debitAgorot: number;
  creditAgorot: number;
} {
  return lines.reduce(
    (sum, line) => ({
      debitAgorot: sum.debitAgorot + line.debitAgorot,
      creditAgorot: sum.creditAgorot + line.creditAgorot,
    }),
    { debitAgorot: 0, creditAgorot: 0 },
  );
}

/** Throws unless the entry is a valid balanced double entry: at least two lines, debits equal credits. */
export function assertBalanced(draft: Pick<JournalDraft, "lines">): void {
  for (const line of draft.lines) {
    const amounts = [line.debitAgorot, line.creditAgorot];
    if (
      amounts.some((value) => !Number.isSafeInteger(value) || value < 0) ||
      line.debitAgorot > 0 === line.creditAgorot > 0
    ) {
      throw new JournalError("invalid_amount");
    }
  }
  if (draft.lines.length < 2) throw new JournalError("empty");
  const sum = totals(draft.lines);
  if (sum.debitAgorot !== sum.creditAgorot)
    throw new JournalError("unbalanced");
}

/**
 * Builds an entry from signed lines; returns null when every amount is zero (nothing to post).
 * Lines on the same account and party are merged so a document never debits and credits one account at once.
 */
export function buildEntry(
  header: Omit<JournalDraft, "lines">,
  lines: readonly DraftLine[],
): JournalDraft | null {
  const merged = new Map<string, { line: DraftLine; net: number }>();
  for (const line of lines) {
    const key = `${line.account}|${line.party?.type ?? ""}|${line.party?.id ?? ""}`;
    const existing = merged.get(key);
    const net = line.debitAgorot - line.creditAgorot;
    if (existing) existing.net += net;
    else merged.set(key, { line, net });
  }
  const result = [...merged.values()].flatMap(({ line, net }) =>
    signedLine(line.account, net, line.party, line.memo),
  );
  if (result.length === 0) return null;
  const draft = { ...header, lines: result };
  assertBalanced(draft);
  return draft;
}

/** The correcting entry for a posted one: every debit becomes a credit and the reverse. */
export function reverseEntry(
  original: Pick<JournalDraft, "lines" | "description">,
  header: Omit<JournalDraft, "lines" | "description"> & {
    description?: string;
  },
): JournalDraft {
  const draft: JournalDraft = {
    ...header,
    description: (header.description ?? `عكس: ${original.description}`).slice(
      0,
      240,
    ),
    lines: original.lines.map((line) => ({
      ...line,
      debitAgorot: line.creditAgorot,
      creditAgorot: line.debitAgorot,
    })),
  };
  assertBalanced(draft);
  return draft;
}

/** The VAT inside a VAT-inclusive amount, rounded to the agora. */
export function includedVat(
  grossAgorot: number,
  rateBasisPoints: number,
): number {
  if (rateBasisPoints <= 0 || grossAgorot === 0) return 0;
  const sign = grossAgorot < 0 ? -1 : 1;
  const gross = Math.abs(grossAgorot);
  return (
    sign * Math.round((gross * rateBasisPoints) / (10_000 + rateBasisPoints))
  );
}
