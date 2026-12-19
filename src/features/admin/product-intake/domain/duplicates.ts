import { normalizeDigits, parseSize, sameSize } from "./size";

export interface CatalogEntry {
  domainId: string;
  nameAr: string;
  brand: string | null;
  archived: boolean;
  variants: Array<{
    labelAr: string;
    barcode: string | null;
    size: string | null;
  }>;
}

export interface DuplicateMatch {
  domainId: string;
  nameAr: string;
  reason: "barcode" | "name_size";
  archived: boolean;
}

/** Arabic text compared without diacritics, letter forms or tatweel, so «منظّف» matches «منظف». */
export function normalizeArabicName(text: string): string {
  return normalizeDigits(text)
    .toLowerCase()
    .replace(/[\u064b-\u065f\u0670\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function tokens(text: string): Set<string> {
  return new Set(
    normalizeArabicName(text)
      .split(" ")
      .filter((token) => token.length > 1),
  );
}

/** Share of words two names have in common (Jaccard). */
export function nameSimilarity(a: string, b: string): number {
  const left = tokens(a);
  const right = tokens(b);
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  return shared / (left.size + right.size - shared);
}

const NAME_THRESHOLD = 0.6;

/**
 * Catalog products the new one may repeat: the same barcode first; otherwise a close name (brand
 * included) with the same size. A different size is a different product, never a duplicate.
 */
export function findDuplicates(
  candidate: {
    nameAr: string;
    brand?: string;
    size?: string;
    barcode?: string;
  },
  catalog: readonly CatalogEntry[],
): DuplicateMatch[] {
  const matches = new Map<string, DuplicateMatch>();
  const barcode = candidate.barcode?.replace(/\D/g, "") ?? "";
  if (barcode.length >= 8) {
    for (const entry of catalog) {
      if (entry.variants.some((variant) => variant.barcode === barcode)) {
        matches.set(entry.domainId, {
          domainId: entry.domainId,
          nameAr: entry.nameAr,
          reason: "barcode",
          archived: entry.archived,
        });
      }
    }
  }
  const size = parseSize(candidate.size);
  const fullName = [candidate.brand, candidate.nameAr]
    .filter(Boolean)
    .join(" ");
  if (candidate.nameAr.trim() && size) {
    for (const entry of catalog) {
      if (matches.has(entry.domainId)) continue;
      const entryName = [entry.brand, entry.nameAr].filter(Boolean).join(" ");
      const similar =
        nameSimilarity(fullName, entryName) >= NAME_THRESHOLD ||
        nameSimilarity(candidate.nameAr, entry.nameAr) >= NAME_THRESHOLD;
      if (!similar) continue;
      const entrySizes = [
        parseSize(entry.nameAr),
        ...entry.variants.flatMap((variant) => [
          parseSize(variant.size),
          parseSize(variant.labelAr),
        ]),
      ];
      if (entrySizes.some((item) => sameSize(item, size))) {
        matches.set(entry.domainId, {
          domainId: entry.domainId,
          nameAr: entry.nameAr,
          reason: "name_size",
          archived: entry.archived,
        });
      }
    }
  }
  return [...matches.values()];
}
