import { parsePackCount, parseSize, sameSize, type ParsedSize } from "./size";

/** Where prices were searched, widest last. Jenin and the rest of the West Bank are searched first. */
export const marketScopes = ["west_bank", "palestine", "region"] as const;
export type MarketScope = (typeof marketScopes)[number];

export const marketScopeLabels: Record<MarketScope | "jenin", string> = {
  jenin: "جنين",
  west_bank: "جنين والضفة الغربية",
  palestine: "فلسطين",
  region: "فلسطين والمنطقة (الأردن والداخل)",
};

/** One price as reported by the search step; nothing here is trusted until it is checked. */
export interface MarketObservation {
  storeName: string;
  url: string;
  priceAgorot: number;
  sizeText: string;
  packText: string;
  isOffer: boolean;
  deliveryFeeAgorot: number | null;
  /** The day this store observed the price (our check), YYYY-MM-DD. */
  checkedOn: string;
  /** The date the page itself shows for the price, when it shows one. */
  pageDate: string | null;
  scope: MarketScope | "jenin";
}

export type ExclusionReason =
  | "unverified_source"
  | "missing_date"
  | "stale"
  | "different_size"
  | "unknown_size"
  | "different_pack"
  | "invalid_price";

export const exclusionLabels: Record<ExclusionReason, string> = {
  unverified_source: "الرابط لم يظهر في نتائج البحث",
  missing_date: "بلا تاريخ",
  stale: "سعر قديم",
  different_size: "حجم مختلف",
  unknown_size: "الحجم غير مذكور",
  different_pack: "عدد قطع مختلف",
  invalid_price: "سعر غير صالح",
};

export interface ClassifiedObservation extends MarketObservation {
  comparable: boolean;
  exclusionReason: ExclusionReason | null;
  packCount: number;
}

export const MAX_EVIDENCE_AGE_DAYS = 120;
/** Fewer regular (non-offer) comparable prices than this is «أسعار السوق غير كافية». */
export const MIN_COMPARABLE_PRICES = 2;

function daysBetween(from: string, to: Date): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) return null;
  const time = Date.parse(`${from}T00:00:00Z`);
  if (Number.isNaN(time)) return null;
  return Math.floor((to.getTime() - time) / 86_400_000);
}

/**
 * Splits found prices into direct comparisons and excluded ones. A price counts only when its page
 * really came back from the web search, it is dated and recent, and it is for the same size and the
 * same number of pieces. Delivery fees are kept apart and never added to the price.
 */
export function classifyObservations(
  target: { size: ParsedSize | null; packCount: number },
  observations: readonly MarketObservation[],
  options: { today: Date; searchedUrls: ReadonlySet<string> },
): ClassifiedObservation[] {
  return observations.map((observation) => {
    const packCount = parsePackCount(observation.packText);
    const exclude = (exclusionReason: ExclusionReason) => ({
      ...observation,
      packCount,
      comparable: false,
      exclusionReason,
    });
    if (!options.searchedUrls.has(normalizeUrl(observation.url)))
      return exclude("unverified_source");
    if (
      !Number.isInteger(observation.priceAgorot) ||
      observation.priceAgorot <= 0 ||
      observation.priceAgorot > 1_000_000
    )
      return exclude("invalid_price");
    if (daysBetween(observation.checkedOn, options.today) === null)
      return exclude("missing_date");
    const age = observation.pageDate
      ? daysBetween(observation.pageDate, options.today)
      : null;
    if (age !== null && (age > MAX_EVIDENCE_AGE_DAYS || age < -1))
      return exclude("stale");
    if (target.size) {
      const size = parseSize(observation.sizeText);
      if (!size) return exclude("unknown_size");
      if (!sameSize(size, target.size)) return exclude("different_size");
    }
    if (packCount !== target.packCount) return exclude("different_pack");
    return {
      ...observation,
      packCount,
      comparable: true,
      exclusionReason: null,
    };
  });
}

export interface MarketSummary {
  sufficient: boolean;
  regularCount: number;
  offerCount: number;
  minAgorot: number | null;
  maxAgorot: number | null;
  medianAgorot: number | null;
}

/** The range uses regular prices only; temporary offers are shown but do not set the range. */
export function summarizeMarket(
  classified: readonly ClassifiedObservation[],
): MarketSummary {
  const comparable = classified.filter((item) => item.comparable);
  const regular = comparable
    .filter((item) => !item.isOffer)
    .map((item) => item.priceAgorot)
    .sort((a, b) => a - b);
  const offerCount = comparable.length - regular.length;
  if (regular.length < MIN_COMPARABLE_PRICES) {
    return {
      sufficient: false,
      regularCount: regular.length,
      offerCount,
      minAgorot: null,
      maxAgorot: null,
      medianAgorot: null,
    };
  }
  const middle = Math.floor(regular.length / 2);
  const median =
    regular.length % 2
      ? regular[middle]!
      : Math.round((regular[middle - 1]! + regular[middle]!) / 2);
  return {
    sufficient: true,
    regularCount: regular.length,
    offerCount,
    minAgorot: regular[0]!,
    maxAgorot: regular.at(-1)!,
    medianAgorot: median,
  };
}

/** Same page whatever the trailing slash, fragment or letter case of the host. */
export function normalizeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    parsed.hash = "";
    return `${parsed.protocol}//${parsed.host.toLowerCase()}${parsed.pathname.replace(/\/+$/, "")}${parsed.search}`;
  } catch {
    return "";
  }
}

/** Barcode first; otherwise brand, name, size and pack count, as a shopper would search. */
export function marketSearchQuery(item: {
  barcode?: string;
  brand?: string;
  nameAr?: string;
  size?: string;
  packCount?: number;
}): { kind: "barcode" | "name"; query: string } {
  const barcode = item.barcode?.replace(/\D/g, "") ?? "";
  if (barcode.length >= 8) return { kind: "barcode", query: barcode };
  const pack =
    item.packCount && item.packCount > 1 ? `${item.packCount} حبات` : "";
  return {
    kind: "name",
    query: [item.brand, item.nameAr, item.size, pack]
      .map((part) => part?.trim())
      .filter(Boolean)
      .join(" "),
  };
}
