import "server-only";

import { and, asc, desc, eq, isNull, max } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

import type { AdminCatalogService } from "@/features/admin/application/admin-catalog-service";
import type { CatalogAuthoringService } from "@/features/admin/application/catalog-authoring-service";
import { assertPermission } from "@/features/admin/domain/permissions";
import type { AdminActor } from "@/features/admin/domain/admin-actor";
import type { InventoryService } from "@/features/inventory/application/inventory-service";
import type { ProductImageAnalyzer } from "@/server/ai/product-image-analyzer";
import * as schema from "@/server/db/schema";
import type { ProductImageStore } from "@/server/storage/product-images";

import { findDuplicates, type CatalogEntry } from "../domain/duplicates";
import {
  REVIEW_CONFIDENCE,
  chosenPhoto,
  intakeFieldNames,
  publishIntakeItem,
  type IntakeItem,
  type IntakePhoto,
  type IntakeSuggestions,
  type IntakeValues,
  type PublishOutcome,
} from "../domain/intake-item";
import { suggestSellPrice } from "../domain/pricing";
import { parsePackCount } from "../domain/size";
import type { BackgroundRemover } from "./background-remover";
import {
  centreCrop,
  forAnalysis,
  isolateProduct,
  normalizePhoto,
  originalAsWebp,
  OUTPUT_SIDE,
} from "./image-pipeline";
import {
  researchMarket,
  type MarketResearch,
  type ScopeSearcher,
} from "./market-research";

type Database = PostgresJsDatabase<typeof schema>;

export const MAX_PHOTOS_PER_PRODUCT = 4;
export const MAX_ITEMS_PER_BATCH = 30;

export class IntakeError extends Error {
  constructor(
    readonly code:
      | "not_found"
      | "batch_full"
      | "too_many_photos"
      | "no_photo"
      | "published"
      | "invalid_input",
  ) {
    super(code);
  }
}

export interface IntakeItemView extends IntakeItem {
  position: number;
  suggestions: IntakeSuggestions;
  market:
    | (MarketResearch & { suggestion: ReturnType<typeof suggestSellPrice> })
    | null;
  error: string | null;
}

export interface IntakeDependencies {
  database: Database;
  catalog: AdminCatalogService;
  authoring: CatalogAuthoringService;
  inventory: InventoryService;
  images: () => ProductImageStore;
  analyzer: () => ProductImageAnalyzer;
  remover: () => BackgroundRemover;
  searcher: () => ScopeSearcher;
  /** Reads a stored original back for a retry. */
  readImage: (src: string) => Promise<Buffer>;
  categories: () => Promise<Array<{ code: string; nameAr: string }>>;
}

function toView(
  row: typeof schema.productIntakeItems.$inferSelect,
): IntakeItemView {
  return {
    id: row.id,
    position: row.position,
    status: row.status as IntakeItem["status"],
    photos: row.photos as IntakePhoto[],
    values: row.values as IntakeValues,
    suggestions: (row.suggestions ?? {}) as IntakeSuggestions,
    duplicates: row.duplicates as IntakeItem["duplicates"],
    market: (row.market as IntakeItemView["market"]) ?? null,
    costAgorot: row.costAgorot,
    sellPriceAgorot: row.sellPriceAgorot,
    stockQuantity: row.stockQuantity,
    publishedProductId: row.publishedProductId,
    error: row.error,
  };
}

/** Owner only: it creates products, records costs and opening stock. */
function assertOwner(actor: AdminActor) {
  assertPermission(actor, "settings.manage");
  assertPermission(actor, "stock.adjust");
}

export class ProductIntakeService {
  constructor(private readonly deps: IntakeDependencies) {}

  async createBatch(actor: AdminActor): Promise<string> {
    assertOwner(actor);
    const [row] = await this.deps.database
      .insert(schema.productIntakeBatches)
      .values({ createdBy: actor.id })
      .returning({ id: schema.productIntakeBatches.id });
    return row!.id;
  }

  /** The newest batch that still has unpublished work, so a closed tab never loses a session. */
  async latestOpenBatch(actor: AdminActor): Promise<string | null> {
    assertOwner(actor);
    const [row] = await this.deps.database
      .select({ id: schema.productIntakeBatches.id })
      .from(schema.productIntakeBatches)
      .where(eq(schema.productIntakeBatches.status, "open"))
      .orderBy(desc(schema.productIntakeBatches.createdAt))
      .limit(1);
    return row?.id ?? null;
  }

  async getBatch(actor: AdminActor, batchId: string) {
    assertOwner(actor);
    const [batch] = await this.deps.database
      .select()
      .from(schema.productIntakeBatches)
      .where(eq(schema.productIntakeBatches.id, batchId))
      .limit(1);
    if (!batch) throw new IntakeError("not_found");
    const rows = await this.deps.database
      .select()
      .from(schema.productIntakeItems)
      .where(eq(schema.productIntakeItems.batchId, batchId))
      .orderBy(asc(schema.productIntakeItems.position));
    return { id: batch.id, status: batch.status, items: rows.map(toView) };
  }

  private async item(itemId: string) {
    const [row] = await this.deps.database
      .select()
      .from(schema.productIntakeItems)
      .where(eq(schema.productIntakeItems.id, itemId))
      .limit(1);
    if (!row) throw new IntakeError("not_found");
    return row;
  }

  private async save(
    itemId: string,
    patch: Partial<typeof schema.productIntakeItems.$inferInsert>,
  ) {
    const [row] = await this.deps.database
      .update(schema.productIntakeItems)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(schema.productIntakeItems.id, itemId))
      .returning();
    if (!row) throw new IntakeError("not_found");
    return toView(row);
  }

  /**
   * Adds one product made of one or more photos. The row is written first and every later step
   * saves its result, so a failed photo or reading leaves the others and this row intact.
   */
  async addItem(
    actor: AdminActor,
    batchId: string,
    photos: Buffer[],
  ): Promise<IntakeItemView> {
    assertOwner(actor);
    if (!photos.length) throw new IntakeError("no_photo");
    if (photos.length > MAX_PHOTOS_PER_PRODUCT)
      throw new IntakeError("too_many_photos");
    const batch = await this.getBatch(actor, batchId);
    if (batch.items.length >= MAX_ITEMS_PER_BATCH)
      throw new IntakeError("batch_full");
    const [{ position } = { position: 0 }] = await this.deps.database
      .select({ position: max(schema.productIntakeItems.position) })
      .from(schema.productIntakeItems)
      .where(eq(schema.productIntakeItems.batchId, batchId));
    const [created] = await this.deps.database
      .insert(schema.productIntakeItems)
      .values({ batchId, position: (position ?? 0) + 1 })
      .returning();
    const itemId = created!.id;

    const stored: IntakePhoto[] = [];
    const forReading: Buffer[] = [];
    for (const bytes of photos) {
      let png: Buffer;
      try {
        png = await normalizePhoto(bytes);
      } catch {
        continue;
      }
      const original = await this.deps.images().put(await originalAsWebp(png));
      forReading.push(await forAnalysis(png));
      stored.push(await this.processPhoto(png, original));
      await this.save(itemId, { photos: stored });
    }
    if (!stored.length)
      return this.save(itemId, {
        status: "failed",
        error:
          "تعذّرت قراءة الصور. استخدم JPG أو PNG أو WebP بحجم أقل من 12MB.",
      });

    let suggestions: IntakeSuggestions = {};
    let error: string | null = null;
    try {
      suggestions = await this.read(forReading);
    } catch {
      error = "تعذّرت قراءة العبوة تلقائياً. اكتب البيانات بنفسك.";
    }
    const values: IntakeValues = Object.fromEntries(
      Object.entries(suggestions)
        .filter(([, field]) => field?.value)
        .map(([name, field]) => [name, field!.value]),
    );
    return this.save(itemId, {
      status: "ready",
      suggestions,
      values,
      duplicates: await this.duplicatesFor(values),
      error,
    });
  }

  private async processPhoto(
    png: Buffer,
    original: { src: string; width: number; height: number },
  ): Promise<IntakePhoto> {
    try {
      const isolated = await isolateProduct(png, this.deps.remover());
      if (!isolated.webp)
        return {
          originalSrc: original.src,
          processedSrc: null,
          width: original.width,
          height: original.height,
          quality: isolated.quality,
          use: "original",
          processingError: "لم يُعثر على المنتج في الصورة.",
        };
      const processed = await this.deps.images().put(isolated.webp);
      return {
        originalSrc: original.src,
        processedSrc: processed.src,
        width: OUTPUT_SIDE,
        height: OUTPUT_SIDE,
        quality: isolated.quality,
        // A weak cut-out is never chosen for the owner; she can still pick it.
        use: isolated.quality.weak ? "original" : "processed",
      };
    } catch {
      return {
        originalSrc: original.src,
        processedSrc: null,
        width: original.width,
        height: original.height,
        quality: null,
        use: "original",
        processingError: "تعذّر تنظيف الخلفية. يمكن استخدام الصورة الأصلية.",
      };
    }
  }

  private async read(images: Buffer[]): Promise<IntakeSuggestions> {
    const categories = await this.deps.categories();
    const raw = await this.deps.analyzer().analyze({ images, categories });
    const pick = (field: (typeof raw)[keyof typeof raw], strict = false) => {
      if (!field.value) return undefined;
      if (strict && field.source !== "barcode" && field.source !== "label_text")
        return undefined;
      if (strict && field.confidence < 0.85) return undefined;
      return {
        value: field.value,
        confidence: field.confidence,
        needsReview:
          field.confidence < REVIEW_CONFIDENCE || field.source === "inferred",
      };
    };
    const barcode = pick(raw.barcode, true);
    const suggestions: IntakeSuggestions = {
      nameAr: pick(raw.nameAr),
      nameEn: pick(raw.latinName),
      brand: pick(raw.brand),
      size: pick(raw.size),
      color: pick(raw.color),
      scent: pick(raw.fragrance),
      categoryId: pick(raw.categoryCode),
      description: pick(raw.description),
      // A barcode is offered only when it was read clearly from the pack and looks like one.
      barcode:
        barcode && /^\d{8,14}$/.test(barcode.value) ? barcode : undefined,
      packCount: pick(raw.packageCount),
    };
    return Object.fromEntries(
      Object.entries(suggestions).filter(([, value]) => value),
    ) as IntakeSuggestions;
  }

  private async catalog(): Promise<CatalogEntry[]> {
    const rows = await this.deps.database
      .select({
        domainId: schema.products.domainId,
        nameAr: schema.products.nameAr,
        brand: schema.products.brand,
        archivedAt: schema.products.archivedAt,
        labelAr: schema.productVariants.labelAr,
        barcode: schema.productVariants.barcode,
        attributes: schema.productVariants.attributes,
      })
      .from(schema.products)
      .leftJoin(
        schema.productVariants,
        and(
          eq(schema.productVariants.productId, schema.products.id),
          isNull(schema.productVariants.archivedAt),
        ),
      );
    const byId = new Map<string, CatalogEntry>();
    for (const row of rows) {
      const entry = byId.get(row.domainId) ?? {
        domainId: row.domainId,
        nameAr: row.nameAr,
        brand: row.brand,
        archived: Boolean(row.archivedAt),
        variants: [],
      };
      if (row.labelAr !== null) {
        const attributes = (row.attributes ?? {}) as Record<string, string>;
        entry.variants.push({
          labelAr: row.labelAr,
          barcode: row.barcode,
          size: attributes["الحجم"] ?? null,
        });
      }
      byId.set(row.domainId, entry);
    }
    return [...byId.values()];
  }

  private async duplicatesFor(values: IntakeValues) {
    if (!values.nameAr && !values.barcode) return [];
    return findDuplicates(
      {
        nameAr: values.nameAr ?? "",
        brand: values.brand,
        size: values.size,
        barcode: values.barcode,
      },
      await this.catalog(),
    );
  }

  /** Runs the cut-out again on the middle of the stored original, leaving side objects outside. */
  async retryPhoto(
    actor: AdminActor,
    itemId: string,
    index: number,
  ): Promise<IntakeItemView> {
    assertOwner(actor);
    const row = await this.item(itemId);
    if (row.status === "published") throw new IntakeError("published");
    const photos = [...(row.photos as IntakePhoto[])];
    const photo = photos[index];
    if (!photo) throw new IntakeError("not_found");
    const png = await normalizePhoto(
      await this.deps.readImage(photo.originalSrc),
    );
    const retried = await this.processPhoto(await centreCrop(png), {
      src: photo.originalSrc,
      width: photo.width,
      height: photo.height,
    });
    // The original keeps its own size; only the cut-out is replaced.
    photos[index] = { ...retried, retried: true };
    return this.save(itemId, { photos });
  }

  async research(actor: AdminActor, itemId: string): Promise<IntakeItemView> {
    assertOwner(actor);
    const row = await this.item(itemId);
    if (row.status === "published") throw new IntakeError("published");
    const values = row.values as IntakeValues;
    const result = await researchMarket(
      {
        barcode: values.barcode,
        brand: values.brand,
        nameAr: values.nameAr,
        nameEn: values.nameEn,
        size: values.size,
        packCount: parsePackCount(values.packCount),
      },
      this.deps.searcher(),
    );
    const suggestion = suggestSellPrice({
      market: result.summary,
      costAgorot: row.costAgorot,
    });
    await this.deps.database.transaction(async (transaction) => {
      await transaction
        .delete(schema.productMarketEvidence)
        .where(eq(schema.productMarketEvidence.itemId, itemId));
      const evidence = result.observations.filter(
        (item) => item.priceAgorot > 0 && item.url.length <= 500,
      );
      if (evidence.length)
        await transaction.insert(schema.productMarketEvidence).values(
          evidence.map((item) => ({
            itemId,
            scope: item.scope,
            storeName: item.storeName.slice(0, 120) || null,
            sourceUrl: item.url,
            priceAgorot: item.priceAgorot,
            sizeLabel: item.sizeText.slice(0, 80) || null,
            packCount: item.packCount,
            isOffer: item.isOffer,
            deliveryFeeAgorot: item.deliveryFeeAgorot,
            checkedOn: item.checkedOn,
            comparable: item.comparable,
            exclusionReason: item.exclusionReason,
          })),
        );
    });
    return this.save(itemId, {
      market: { ...result, suggestion } as unknown as Record<string, unknown>,
    });
  }

  async updateItem(
    actor: AdminActor,
    itemId: string,
    patch: {
      values?: IntakeValues;
      costAgorot?: number | null;
      sellPriceAgorot?: number | null;
      stockQuantity?: number | null;
      photoUse?: Array<"processed" | "original">;
    },
  ): Promise<IntakeItemView> {
    assertOwner(actor);
    const row = await this.item(itemId);
    if (row.status === "published") throw new IntakeError("published");
    const update: Partial<typeof schema.productIntakeItems.$inferInsert> = {};
    if (patch.values) {
      const current = row.values as IntakeValues;
      const values: IntakeValues = { ...current };
      for (const name of intakeFieldNames) {
        const value = patch.values[name];
        if (value !== undefined) values[name] = value.trim();
      }
      if (patch.values.duplicatesAcknowledged !== undefined)
        values.duplicatesAcknowledged = patch.values.duplicatesAcknowledged;
      if (values.categoryId) {
        const categories = await this.deps.categories();
        if (!categories.some((item) => item.code === values.categoryId))
          throw new IntakeError("invalid_input");
      }
      update.values = values;
      const identityChanged = (
        ["nameAr", "brand", "size", "barcode"] as const
      ).some((name) => (current[name] ?? "") !== (values[name] ?? ""));
      if (identityChanged) {
        const duplicates = await this.duplicatesFor(values);
        const before = new Set(
          (row.duplicates as IntakeItem["duplicates"]).map(
            (item) => item.domainId,
          ),
        );
        update.duplicates = duplicates;
        // A match the owner has not seen yet asks for a fresh confirmation.
        if (duplicates.some((item) => !before.has(item.domainId)))
          update.values = { ...values, duplicatesAcknowledged: false };
      }
    }
    if (patch.costAgorot !== undefined) update.costAgorot = patch.costAgorot;
    if (patch.sellPriceAgorot !== undefined)
      update.sellPriceAgorot = patch.sellPriceAgorot;
    if (patch.stockQuantity !== undefined)
      update.stockQuantity = patch.stockQuantity;
    if (patch.photoUse) {
      update.photos = (row.photos as IntakePhoto[]).map((photo, index) => {
        const use = patch.photoUse![index] ?? photo.use;
        return {
          ...photo,
          use: use === "processed" && !photo.processedSrc ? "original" : use,
        };
      });
    }
    return this.save(itemId, update);
  }

  async removeItem(actor: AdminActor, itemId: string): Promise<void> {
    assertOwner(actor);
    const row = await this.item(itemId);
    if (row.status === "published") throw new IntakeError("published");
    await this.deps.database
      .delete(schema.productIntakeItems)
      .where(eq(schema.productIntakeItems.id, itemId));
  }

  /**
   * Publishes the batch's ready items one by one. Each item stands alone: a problem in one is reported
   * and the rest go on. Running it again only finishes what is left.
   */
  async publishBatch(
    actor: AdminActor,
    batchId: string,
  ): Promise<Array<{ itemId: string; outcome: PublishOutcome }>> {
    assertOwner(actor);
    const batch = await this.getBatch(actor, batchId);
    const results: Array<{ itemId: string; outcome: PublishOutcome }> = [];
    for (const item of batch.items) {
      if (item.status === "published" || item.status === "failed") continue;
      try {
        results.push({
          itemId: item.id,
          outcome: await this.publishOne(actor, item),
        });
      } catch {
        results.push({
          itemId: item.id,
          outcome: { ok: false, problems: ["تعذّر النشر. حاول مرة أخرى."] },
        });
      }
    }
    const after = await this.getBatch(actor, batchId);
    if (
      after.items.every(
        (item) => item.status === "published" || item.status === "failed",
      )
    )
      await this.deps.database
        .update(schema.productIntakeBatches)
        .set({ status: "published", updatedAt: new Date() })
        .where(eq(schema.productIntakeBatches.id, batchId));
    return results;
  }

  private publishOne(actor: AdminActor, item: IntakeItemView) {
    const { catalog, authoring, inventory, database } = this.deps;
    return publishIntakeItem(item, {
      findProduct: async (domainId) => {
        const product = await catalog.getByDomainId(actor, domainId);
        if (!product) return null;
        const variant =
          product.variants.find((entry) => entry.isDefault) ??
          product.variants[0];
        return variant ? { variantId: variant.id } : null;
      },
      createProduct: async (domainId, current) => {
        const photo = chosenPhoto(current)!;
        const values = current.values;
        const description = [
          values.description,
          values.scent ? `الرائحة: ${values.scent}` : "",
          values.color ? `اللون: ${values.color}` : "",
        ]
          .filter(Boolean)
          .join("\n");
        await catalog.createCaptured(actor, {
          domainId,
          slug: domainId,
          nameAr: values.nameAr!.trim(),
          latinName: undefined,
          nameEn: values.nameEn || undefined,
          priceAgorot: current.sellPriceAgorot!,
          categoryId: values.categoryId as never,
          description: description || undefined,
          unit: undefined,
          brand: values.brand || undefined,
          size: values.size || undefined,
          barcode: values.barcode || undefined,
          imageSrc: photo.src,
          imageWidth: photo.width,
          imageHeight: photo.height,
        });
      },
      linkProduct: async (itemId, domainId) => {
        await database
          .update(schema.productIntakeItems)
          .set({ publishedProductId: domainId, updatedAt: new Date() })
          .where(
            and(
              eq(schema.productIntakeItems.id, itemId),
              isNull(schema.productIntakeItems.publishedProductId),
            ),
          );
      },
      addOpeningStock: async (input) => {
        await inventory.adjust(actor, {
          idempotencyKey: input.idempotencyKey,
          variantId: input.variantId,
          reason: "opening_balance",
          quantityMilli: input.quantity * 1_000,
          unitCostAgorot: input.costAgorot,
          note: "رصيد افتتاحي من «أضف منتجات بالصور»",
        });
      },
      publishProduct: (domainId) =>
        authoring.setPublication(actor, {
          domainId,
          publication: "published",
          availability: "available",
          acceptPlaceholder: true,
        }),
      markPublished: async (itemId) => {
        await database
          .update(schema.productIntakeItems)
          .set({
            status: "published",
            publishedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(schema.productIntakeItems.id, itemId));
      },
    });
  }
}
