/** Sizes as written on packs and shop pages («1 لتر», «750مل», «1.5L», «3 كغ»), in one base unit. */
export interface ParsedSize {
  kind: "volume" | "mass";
  /** Millilitres for volume, grams for mass. */
  base: number;
}

const ARABIC_DIGITS = /[٠-٩۰-۹]/g;

export function normalizeDigits(text: string): string {
  return text
    .replace(ARABIC_DIGITS, (digit) =>
      String(((digit.charCodeAt(0) - 0x0660) % 0x90) % 10),
    )
    .replace(/٫/g, ".")
    .replace(/,(?=\d)/g, ".");
}

const UNITS: Array<{
  pattern: RegExp;
  kind: ParsedSize["kind"];
  factor: number;
}> = [
  // Hebrew forms come from Israeli shop pages the market search often returns.
  { pattern: /^(ml|مل|ملل|مللتر|ملليلتر|مليلتر|מל)$/, kind: "volume", factor: 1 },
  { pattern: /^(l|lt|ltr|لتر|ل|ليتر|ל|ליטר)$/, kind: "volume", factor: 1_000 },
  { pattern: /^(g|gr|gm|غ|غم|غرام|جرام|جم|ג|גרם)$/, kind: "mass", factor: 1 },
  { pattern: /^(kg|كغ|كغم|كيلو|كيلوغرام|كجم|קג|קילו)$/, kind: "mass", factor: 1_000 },
];

export function parseSize(text: string | null | undefined): ParsedSize | null {
  if (!text) return null;
  // Hebrew abbreviations carry quote marks («7 ק"ג», «400 מ"ל»), so they are dropped first.
  const match = /(\d+(?:\.\d+)?)\s*([a-z\u0590-\u05ff\u0600-\u06ff]+)/i.exec(
    normalizeDigits(text)
      .replace(/["'\u05f3\u05f4]/g, "")
      .toLowerCase(),
  );
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = UNITS.find((item) => item.pattern.test(match[2]!));
  if (!unit || !Number.isFinite(amount) || amount <= 0) return null;
  return { kind: unit.kind, base: Math.round(amount * unit.factor) };
}

export function sameSize(a: ParsedSize | null, b: ParsedSize | null): boolean {
  return Boolean(a && b && a.kind === b.kind && a.base === b.base);
}

/** Pack count written as «6 حبات», «x3», «عبوة 2»; one piece when nothing says otherwise. */
export function parsePackCount(text: string | null | undefined): number {
  if (!text) return 1;
  const value = normalizeDigits(text);
  const match =
    /(?:x|×|\*)\s*(\d{1,3})\b/i.exec(value) ??
    /(\d{1,3})\s*(?:حبات|حبة|قطع|قطعة|عبوات|pcs|pack|pieces)/i.exec(value) ??
    /^\s*(\d{1,3})\s*$/.exec(value);
  const count = match ? Number(match[1]) : 1;
  return count >= 1 ? count : 1;
}
