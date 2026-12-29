import { createHash } from "node:crypto";

import type { DuplicateMatch } from "./duplicates";
import type { IsolationQuality } from "./isolation";

export const intakeFieldNames = [
  "nameAr",
  "nameEn",
  "brand",
  "size",
  "color",
  "scent",
  "categoryId",
  "description",
  "barcode",
  "packCount",
] as const;
export type IntakeFieldName = (typeof intakeFieldNames)[number];

export type IntakeValues = Partial<Record<IntakeFieldName, string>> & {
  /** The owner looked at the possible duplicates and still wants a new product. */
  duplicatesAcknowledged?: boolean;
};

export interface FieldSuggestion {
  value: string;
  confidence: number;
  needsReview: boolean;
}
export type IntakeSuggestions = Partial<
  Record<IntakeFieldName, FieldSuggestion>
>;

export interface IntakePhoto {
  originalSrc: string;
  processedSrc: string | null;
  width: number;
  height: number;
  quality: IsolationQuality | null;
  use: "processed" | "original";
  /** Why the clean photo could not be made, when it could not. */
  processingError?: string;
  /** The cut-out was made again from the middle of the photo. */
  retried?: boolean;
}

export interface IntakeItem {
  id: string;
  status: "processing" | "ready" | "failed" | "published";
  photos: IntakePhoto[];
  values: IntakeValues;
  duplicates: DuplicateMatch[];
  costAgorot: number | null;
  sellPriceAgorot: number | null;
  stockQuantity: number | null;
  publishedProductId: string | null;
}

/** A field is checked by the owner when the reading is unsure; a barcode only counts when clearly read. */
export const REVIEW_CONFIDENCE = 0.75;

export function chosenPhoto(item: Pick<IntakeItem, "photos">) {
  const photo = item.photos[0];
  if (!photo) return null;
  const src =
    photo.use === "processed" && photo.processedSrc
      ? photo.processedSrc
      : photo.originalSrc;
  return { src, width: photo.width, height: photo.height };
}

/** Problems that stop one item from being published, in the owner's words. */
export function publishProblems(item: IntakeItem): string[] {
  const problems: string[] = [];
  const name = item.values.nameAr?.trim() ?? "";
  if (name.length < 2) problems.push("اكتب اسم المنتج.");
  if (!item.values.categoryId) problems.push("اختر القسم.");
  if (!item.sellPriceAgorot || item.sellPriceAgorot <= 0)
    problems.push("اكتب سعر البيع.");
  if (!chosenPhoto(item)) problems.push("لا توجد صورة للمنتج.");
  if (item.stockQuantity && item.stockQuantity > 0 && !item.costAgorot)
    problems.push("اكتب تكلفة القطعة لتسجيل الكمية.");
  if (item.duplicates.length && !item.values.duplicatesAcknowledged)
    problems.push(
      "يوجد منتج مشابه في الكتالوج. راجعه أو أكّد أنه منتج جديد.",
    );
  return problems;
}

/** Fixed per item, so a retried publish finds the product it already made instead of making another. */
export function intakeProductDomainId(itemId: string): string {
  return `photo-${itemId
    .replace(/[^a-f0-9]/gi, "")
    .toLowerCase()
    .slice(0, 12)}`;
}

/** Fixed per item, so the opening stock is recorded once however often publishing is retried. */
export function intakeStockKey(itemId: string): string {
  const hex = createHash("sha256")
    .update(`product-intake:${itemId}:opening-stock`)
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export interface PublishPorts {
  findProduct(domainId: string): Promise<{ variantId: string } | null>;
  createProduct(domainId: string, item: IntakeItem): Promise<void>;
  /** Records the product on the item; a no-op when it is already recorded. */
  linkProduct(itemId: string, domainId: string): Promise<void>;
  addOpeningStock(input: {
    idempotencyKey: string;
    variantId: string;
    quantity: number;
    costAgorot: number;
  }): Promise<void>;
  publishProduct(domainId: string): Promise<void>;
  markPublished(itemId: string): Promise<void>;
}

export type PublishOutcome =
  | { ok: true; domainId: string; created: boolean }
  | { ok: false; problems: string[]; domainId?: string };

/**
 * Publishes one item. Every step can run again safely: the product id and the stock key come from the
 * item id, the product is looked up before it is made, and a duplicate insert from a parallel retry is
 * treated as «already made».
 */
export async function publishIntakeItem(
  item: IntakeItem,
  ports: PublishPorts,
): Promise<PublishOutcome> {
  const problems = publishProblems(item);
  if (problems.length) return { ok: false, problems };
  const domainId = item.publishedProductId ?? intakeProductDomainId(item.id);
  let created = false;
  let product = await ports.findProduct(domainId);
  if (!product) {
    try {
      await ports.createProduct(domainId, item);
      created = true;
    } catch (error) {
      product = await ports.findProduct(domainId);
      if (!product) throw error;
    }
    product ??= await ports.findProduct(domainId);
    if (!product) return { ok: false, problems: ["تعذّر إنشاء المنتج."] };
  }
  await ports.linkProduct(item.id, domainId);
  if (item.stockQuantity && item.stockQuantity > 0 && item.costAgorot) {
    await ports.addOpeningStock({
      idempotencyKey: intakeStockKey(item.id),
      variantId: product.variantId,
      quantity: item.stockQuantity,
      costAgorot: item.costAgorot,
    });
  }
  await ports.publishProduct(domainId);
  await ports.markPublished(item.id);
  return { ok: true, domainId, created };
}
