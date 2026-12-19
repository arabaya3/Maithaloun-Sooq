import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AdminCatalogService } from "@/features/admin/application/admin-catalog-service";
import { CatalogAuthoringService } from "@/features/admin/application/catalog-authoring-service";
import type { AdminActor } from "@/features/admin/domain/admin-actor";
import { intakeStockKey } from "@/features/admin/product-intake/domain/intake-item";
import {
  ProductIntakeService,
  type IntakeItemView,
} from "@/features/admin/product-intake/server/intake-service";
import type { ScopeSearcher } from "@/features/admin/product-intake/server/market-research";
import { normalizeUrl } from "@/features/admin/product-intake/domain/market";
import { InventoryService } from "@/features/inventory/application/inventory-service";
import { listAssignableCategories } from "@/features/catalog/infrastructure/category-queries";
import type {
  CandidateField,
  ProductImageAnalyzer,
} from "@/server/ai/product-image-analyzer";
import * as schema from "@/server/db/schema";
import {
  resetTestDatabase,
  testDatabaseConnection,
} from "@/test/test-database";

import { createOperatorActor, createOwnerActor } from "./support";

const { db, client } = testDatabaseConnection;

const field = (
  value: string,
  confidence = 0.9,
  source: CandidateField["source"] = "label_text",
): CandidateField => ({ value, confidence, source, image: 0 });
const none = field("", 0, "none");

let category = "";
const analyzer: ProductImageAnalyzer = {
  async analyze() {
    return {
      nameAr: field("منظف زجاج لامع"),
      brand: field("Clear"),
      latinName: none,
      categoryCode: field(category, 0.5, "inferred"),
      description: none,
      size: field("750 مل", 0.6),
      unit: none,
      barcode: field("7290011122233", 0.95, "barcode"),
      fragrance: field("ليمون"),
      color: none,
      packageCount: none,
    };
  },
};

const searcher: ScopeSearcher = async ({ scope }) =>
  scope === "west_bank"
    ? {
        searchedUrls: [normalizeUrl("https://a.example/1")],
        observations: [
          {
            storeName: "متجر أ",
            url: "https://a.example/1",
            priceAgorot: 1_500,
            sizeText: "750 مل",
            packText: "",
            isOffer: false,
            deliveryFeeAgorot: 1_000,
            pageDate: null,
          },
          {
            storeName: "مخترع",
            url: "https://not-searched.example/x",
            priceAgorot: 100,
            sizeText: "750 مل",
            packText: "",
            isOffer: false,
            deliveryFeeAgorot: null,
            pageDate: null,
          },
        ],
      }
    : { searchedUrls: [], observations: [] };

/** Stored photos stay in memory; their addresses look like the dev store's. */
const stored = new Map<string, Buffer>();
const images = () => ({
  async put(webp: Buffer) {
    const src = `/dev-product-images/${randomUUID()}.webp`;
    stored.set(src, webp);
    const meta = await sharp(webp).metadata();
    return { src, width: meta.width ?? 1, height: meta.height ?? 1 };
  },
});

const cornerRemover = async (png: Buffer) => {
  const { data, info } = await sharp(png)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const rgba = Buffer.alloc(info.width * info.height * 4);
  for (let pixel = 0; pixel < info.width * info.height; pixel += 1) {
    data.copy(rgba, pixel * 4, pixel * 3, pixel * 3 + 3);
    rgba[pixel * 4 + 3] = Math.abs(data[pixel * 3]! - data[0]!) > 40 ? 255 : 0;
  }
  return sharp(rgba, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .png()
    .toBuffer();
};

async function bottlePhoto() {
  const bottle = await sharp({
    create: { width: 120, height: 260, channels: 3, background: "#0f766e" },
  })
    .png()
    .toBuffer();
  return sharp({
    create: { width: 500, height: 400, channels: 3, background: "#ffffff" },
  })
    .composite([{ input: bottle, left: 190, top: 70 }])
    .jpeg()
    .toBuffer();
}

const catalog = new AdminCatalogService(db);
const authoring = new CatalogAuthoringService(db);
const inventory = new InventoryService(db);
const service = new ProductIntakeService({
  database: db,
  catalog,
  authoring,
  inventory,
  images,
  analyzer: () => analyzer,
  remover: () => cornerRemover,
  searcher: () => searcher,
  readImage: async (src) => stored.get(src)!,
  categories: () => listAssignableCategories(db),
});

let owner: AdminActor;

beforeAll(async () => {
  await resetTestDatabase();
  owner = await createOwnerActor();
  category = (await listAssignableCategories(db))[0]!.code;
});

afterAll(async () => {
  await resetTestDatabase();
});

describe("product photo intake", () => {
  it("adds isolated tables with row level security", async () => {
    const rows = await client.unsafe(`
      SELECT c.relname AS table, c.relrowsecurity AS rls FROM pg_class c
      WHERE c.relname IN ('product_intake_batches', 'product_intake_items', 'product_market_evidence')
      ORDER BY c.relname`);
    expect(rows.map((row) => [row.table, row.rls])).toEqual([
      ["product_intake_batches", true],
      ["product_intake_items", true],
      ["product_market_evidence", true],
    ]);
  });

  it("keeps the batch's other products when one photo set fails", async () => {
    const batchId = await service.createBatch(owner);
    const good = await service.addItem(owner, batchId, [
      await bottlePhoto(),
      Buffer.from("not an image"),
    ]);
    const bad = await service.addItem(owner, batchId, [Buffer.from("broken")]);
    expect(good.status).toBe("ready");
    expect(good.photos).toHaveLength(1);
    expect(good.photos[0]!.processedSrc).toMatch(/^\/dev-product-images\//);
    expect(good.values).toMatchObject({
      nameAr: "منظف زجاج لامع",
      barcode: "7290011122233",
      scent: "ليمون",
    });
    expect(good.suggestions.size?.needsReview).toBe(true);
    expect(good.suggestions.categoryId?.needsReview).toBe(true);
    expect(good.suggestions.nameAr?.needsReview).toBe(false);
    expect(bad.status).toBe("failed");
    const batch = await service.getBatch(owner, batchId);
    expect(batch.items.map((item) => item.status)).toEqual(["ready", "failed"]);
  });

  it("refuses an operator", async () => {
    const operator = await createOperatorActor();
    await expect(service.createBatch(operator)).rejects.toThrow();
  });

  it("finds a catalog product with the same barcode before creating", async () => {
    await catalog.createCaptured(owner, {
      domainId: "existing-glass",
      slug: "existing-glass",
      nameAr: "منظف زجاج",
      priceAgorot: 1_000,
      categoryId: category as never,
      barcode: "7290011122233",
      imageSrc: `/dev-product-images/${randomUUID()}.webp`,
      imageWidth: 100,
      imageHeight: 100,
    });
    const batchId = await service.createBatch(owner);
    const item = await service.addItem(owner, batchId, [await bottlePhoto()]);
    expect(item.duplicates).toEqual([
      expect.objectContaining({
        domainId: "existing-glass",
        reason: "barcode",
      }),
    ]);
  });

  it("keeps only searched, comparable prices as evidence and says when they are not enough", async () => {
    const batchId = await service.createBatch(owner);
    const item = await service.addItem(owner, batchId, [await bottlePhoto()]);
    const researched = await service.research(owner, item.id);
    expect(researched.market?.scopesSearched).toEqual([
      "west_bank",
      "palestine",
      "region",
    ]);
    expect(researched.market?.summary.sufficient).toBe(false);
    expect(researched.market?.suggestion.suggestedAgorot).toBeNull();
    const evidence = await db
      .select()
      .from(schema.productMarketEvidence)
      .where(eq(schema.productMarketEvidence.itemId, item.id));
    expect(
      evidence
        .map((row) => [
          row.sourceUrl,
          row.comparable,
          row.exclusionReason,
          row.deliveryFeeAgorot,
        ])
        .sort(),
    ).toEqual([
      ["https://a.example/1", true, null, 1_000],
      ["https://not-searched.example/x", false, "unverified_source", null],
    ]);
  });

  it("publishes once, with one stock movement, however often and however concurrently it is retried", async () => {
    const batchId = await service.createBatch(owner);
    let item: IntakeItemView = await service.addItem(owner, batchId, [
      await bottlePhoto(),
    ]);
    item = await service.updateItem(owner, item.id, {
      values: { categoryId: category, duplicatesAcknowledged: true },
      costAgorot: 900,
      sellPriceAgorot: 1_400,
      stockQuantity: 6,
    });
    const [first, second] = await Promise.all([
      service.publishBatch(owner, batchId),
      service.publishBatch(owner, batchId),
    ]);
    const third = await service.publishBatch(owner, batchId);
    expect([...first, ...second].some((result) => result.outcome.ok)).toBe(
      true,
    );
    expect(third).toEqual([]);

    const after = await service.getBatch(owner, batchId);
    expect(after.status).toBe("published");
    const domainId = after.items[0]!.publishedProductId!;
    const products = await db
      .select()
      .from(schema.products)
      .where(eq(schema.products.domainId, domainId));
    expect(products).toHaveLength(1);
    expect(products[0]).toMatchObject({
      publication: "published",
      availability: "available",
      priceAgorot: 1_400,
      imageKind: "image",
    });
    expect(products[0]!.imageSrc).toBe(item.photos[0]!.processedSrc);
    const adjustments = await db
      .select()
      .from(schema.inventoryAdjustments)
      .where(
        eq(schema.inventoryAdjustments.idempotencyKey, intakeStockKey(item.id)),
      );
    expect(adjustments).toHaveLength(1);
    const stock = await inventory.getVariantStock(
      owner,
      `${domainId}--default`,
    );
    expect(stock?.stock.onHandMilli).toBe(6_000);
    await expect(
      service.updateItem(owner, item.id, { sellPriceAgorot: 1 }),
    ).rejects.toThrow("published");
  });
});
