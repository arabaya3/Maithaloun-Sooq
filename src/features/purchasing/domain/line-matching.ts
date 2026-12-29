import { toLatinDigits } from "@/shared/lib/digits";
import {
  normalizeArabicText,
  normalizeReference,
} from "@/shared/lib/normalize-arabic";

import type { ExtractionMatchMethod } from "./purchase-constants";

export interface CatalogVariant {
  variantId: string;
  productName: string;
  variantLabel: string | null;
  sku: string | null;
  barcode: string | null;
}

export interface MatchInput {
  name: string;
  barcode?: string;
  sku?: string;
  size?: string;
}

export interface MatchCandidate {
  variantId: string;
  label: string;
  score: number;
}

export interface MatchResult {
  status: "matched" | "suggested" | "unmatched";
  method: ExtractionMatchMethod | null;
  variantId: string | null;
  confidence: number | null;
  candidates: MatchCandidate[];
}

export const FUZZY_SUGGESTION_THRESHOLD = 45;
// A fuzzy candidate is preselected only when it is near-certain and clearly ahead of the next one.
// It is still shown for review and the owner can change it before anything is saved.
export const FUZZY_AUTO_MATCH_SCORE = 88;
export const FUZZY_AUTO_MATCH_LEAD = 12;
const MAX_CANDIDATES = 4;

export function variantLabel(variant: CatalogVariant): string {
  return variant.variantLabel
    ? `${variant.productName} — ${variant.variantLabel}`
    : variant.productName;
}

function bigrams(value: string): Map<string, number> {
  const compact = value.replace(/\s+/g, "");
  const grams = new Map<string, number>();
  if (compact.length < 2) {
    if (compact) grams.set(compact, 1);
    return grams;
  }
  for (let index = 0; index < compact.length - 1; index += 1) {
    const gram = compact.slice(index, index + 2);
    grams.set(gram, (grams.get(gram) ?? 0) + 1);
  }
  return grams;
}

function dice(left: string, right: string): number {
  const a = bigrams(left);
  const b = bigrams(right);
  let sizeA = 0;
  let sizeB = 0;
  let shared = 0;
  for (const count of a.values()) sizeA += count;
  for (const [gram, count] of b) {
    sizeB += count;
    shared += Math.min(count, a.get(gram) ?? 0);
  }
  if (sizeA + sizeB === 0) return 0;
  return Math.round((200 * shared) / (sizeA + sizeB));
}

// Supplier invoices spell sizes many ways: 1ل, 1 لتر, 1L, 500مل.
const UNIT_WORDS: Record<string, string> = {
  ل: "l",
  لتر: "l",
  ليتر: "l",
  l: "l",
  ltr: "l",
  مل: "ml",
  ملل: "ml",
  ml: "ml",
  كغ: "kg",
  كغم: "kg",
  كيلو: "kg",
  kg: "kg",
  غ: "g",
  غم: "g",
  غرام: "g",
  جم: "g",
  g: "g",
  gr: "g",
  حبه: "pc",
  حبات: "pc",
  قطعه: "pc",
};

export function matchTokens(value: string): string[] {
  return normalizeArabicText(value)
    .replace(/(\d)([^\d\s.])/gu, "$1 $2")
    .replace(/([^\d\s.])(\d)/gu, "$1 $2")
    .split(" ")
    .map((token) => UNIT_WORDS[token] ?? token)
    .map((token) =>
      token.length > 3 && token.startsWith("ال") ? token.slice(2) : token,
    )
    .filter(Boolean);
}

// Brand names appear in Arabic letters on invoices and in Latin letters in the catalog
// (عرعر / Arar, دولفين / Dolphin). Both are reduced to a rough consonant skeleton.
const ARABIC_SOUNDS: Record<string, string> = {
  ب: "b",
  ت: "t",
  ث: "t",
  ج: "g",
  د: "d",
  ذ: "s",
  ر: "r",
  ز: "s",
  س: "s",
  ش: "s",
  ص: "s",
  ض: "d",
  ط: "t",
  ظ: "s",
  غ: "g",
  ف: "f",
  ق: "k",
  ك: "k",
  خ: "k",
  ل: "l",
  م: "m",
  ن: "n",
};
const ARABIC_LETTERS = /[\u0600-\u06ff]/;
const LATIN_WORD = /^[a-z]+$/;

function consonantSkeleton(token: string): string {
  if (ARABIC_LETTERS.test(token)) {
    return [...token].map((letter) => ARABIC_SOUNDS[letter] ?? "").join("");
  }
  return token
    .replace(/ph/g, "f")
    .replace(/[cq]/g, "k")
    .replace(/[jg]/g, "g")
    .replace(/z/g, "s")
    .replace(/x/g, "ks")
    .replace(/p/g, "b")
    .replace(/v/g, "f")
    .replace(/[aeiouyhw]/g, "");
}

function crossScriptScore(left: string, right: string): number {
  const leftLatin = LATIN_WORD.test(left);
  const rightLatin = LATIN_WORD.test(right);
  if (leftLatin === rightLatin) return 0;
  if (!ARABIC_LETTERS.test(leftLatin ? right : left)) return 0;
  const shortest = Math.min(left.length, right.length);
  if (shortest < 3) return 0;
  const a = consonantSkeleton(left);
  const b = consonantSkeleton(right);
  const enough = a.length >= 3 || (a.length === 2 && shortest >= 4);
  return enough && a === b ? 0.8 : 0;
}

function tokenScore(left: string, right: string): number {
  if (left === right) return 1;
  const numeric = /^\d/.test(left) || /^\d/.test(right);
  if (numeric) return 0;
  const crossScript = crossScriptScore(left, right);
  if (crossScript) return crossScript;
  if (
    Math.min(left.length, right.length) >= 3 &&
    (left.startsWith(right) || right.startsWith(left))
  ) {
    return 0.85;
  }
  const score = dice(left, right) / 100;
  return score >= 0.6 ? score : 0;
}

// Word-level overlap that ignores word order and tolerates small spelling differences.
function tokenSimilarity(left: string[], right: string[]): number {
  if (!left.length || !right.length) return 0;
  const best = (from: string[], to: string[]) =>
    from.reduce(
      (total, token) =>
        total + Math.max(...to.map((other) => tokenScore(token, other))),
      0,
    ) / from.length;
  return Math.round(50 * (best(left, right) + best(right, left)));
}

export function similarity(left: string, right: string): number {
  return Math.max(
    dice(normalizeArabicText(left), normalizeArabicText(right)),
    tokenSimilarity(matchTokens(left), matchTokens(right)),
  );
}

function matched(
  method: ExtractionMatchMethod,
  variant: CatalogVariant,
  confidence: number,
): MatchResult {
  return {
    status: "matched",
    method,
    variantId: variant.variantId,
    confidence,
    candidates: [
      {
        variantId: variant.variantId,
        label: variantLabel(variant),
        score: confidence,
      },
    ],
  };
}

function suggested(candidates: MatchCandidate[]): MatchResult {
  return {
    status: candidates.length ? "suggested" : "unmatched",
    method: candidates.length ? "fuzzy" : null,
    variantId: null,
    confidence: candidates[0]?.score ?? null,
    candidates,
  };
}

// Identifiers, exact names and saved supplier wording select a product automatically.
// Fuzzy similarity preselects only a near-certain, unambiguous candidate; otherwise it
// produces suggestions that a person must choose from. Every line is reviewed before saving.
export function matchLine(
  input: MatchInput,
  catalog: readonly CatalogVariant[],
  aliases: ReadonlyMap<string, string>,
): MatchResult {
  const barcode = toLatinDigits(input.barcode ?? "").replace(/\s/g, "");
  if (barcode) {
    const hit = catalog.find((variant) => variant.barcode === barcode);
    if (hit) return matched("barcode", hit, 100);
  }
  const sku = input.sku ? normalizeReference(input.sku) : "";
  if (sku) {
    const hit = catalog.find(
      (variant) => variant.sku && normalizeReference(variant.sku) === sku,
    );
    if (hit) return matched("sku", hit, 100);
  }

  const name = normalizeArabicText(input.name);
  if (!name) return suggested([]);
  const withSize = input.size
    ? normalizeArabicText(`${input.name} ${input.size}`)
    : name;

  const exact = catalog.filter((variant) => {
    const product = normalizeArabicText(variant.productName);
    const full = normalizeArabicText(
      `${variant.productName} ${variant.variantLabel ?? ""}`,
    );
    return [name, withSize].some(
      (value) => value === product || value === full,
    );
  });
  if (exact.length === 1) return matched("exact_name", exact[0]!, 95);
  if (exact.length > 1) {
    const bySize = exact.filter(
      (variant) =>
        normalizeArabicText(
          `${variant.productName} ${variant.variantLabel ?? ""}`,
        ) === withSize,
    );
    if (bySize.length === 1) return matched("exact_name", bySize[0]!, 95);
    return suggested(
      exact.slice(0, MAX_CANDIDATES).map((variant) => ({
        variantId: variant.variantId,
        label: variantLabel(variant),
        score: 80,
      })),
    );
  }

  const aliasVariantId = aliases.get(name);
  if (aliasVariantId) {
    const hit = catalog.find((variant) => variant.variantId === aliasVariantId);
    if (hit) return matched("supplier_alias", hit, 90);
  }

  const scored = catalog
    .map((variant) => ({
      variantId: variant.variantId,
      label: variantLabel(variant),
      score: Math.max(
        similarity(withSize, variantLabel(variant)),
        similarity(name, variant.productName),
      ),
    }))
    .filter((candidate) => candidate.score >= FUZZY_SUGGESTION_THRESHOLD)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_CANDIDATES);
  const [top, next] = scored;
  if (
    top &&
    top.score >= FUZZY_AUTO_MATCH_SCORE &&
    top.score - (next?.score ?? 0) >= FUZZY_AUTO_MATCH_LEAD
  ) {
    return {
      status: "matched",
      method: "fuzzy",
      variantId: top.variantId,
      confidence: top.score,
      candidates: scored,
    };
  }
  return suggested(scored);
}
