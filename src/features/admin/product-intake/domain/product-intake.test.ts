import { describe, expect, it, vi } from "vitest";

import { findDuplicates, type CatalogEntry } from "./duplicates";
import {
  intakeProductDomainId,
  intakeStockKey,
  publishIntakeItem,
  type IntakeItem,
  type PublishPorts,
} from "./intake-item";
import { assessIsolation, mainComponent } from "./isolation";
import {
  classifyObservations,
  marketSearchQuery,
  normalizeUrl,
  summarizeMarket,
  type MarketObservation,
} from "./market";
import { profitPerUnit, suggestSellPrice } from "./pricing";
import { parsePackCount, parseSize } from "./size";

describe("sizes", () => {
  it("reads Arabic and Latin sizes in one unit", () => {
    expect(parseSize("1 لتر")).toEqual({ kind: "volume", base: 1000 });
    // Hebrew units as Israeli shop pages write them.
    expect(parseSize("7 ק''ג")).toEqual({ kind: "mass", base: 7000 });
    expect(parseSize('400 מ"ל')).toEqual({ kind: "volume", base: 400 });
    expect(parseSize("1.5 ליטר")).toEqual({ kind: "volume", base: 1500 });
    expect(parseSize("١٠٠٠ مل")).toEqual({ kind: "volume", base: 1000 });
    expect(parseSize("1.5L")).toEqual({ kind: "volume", base: 1500 });
    expect(parseSize("750مل")).toEqual({ kind: "volume", base: 750 });
    expect(parseSize("3 كغ")).toEqual({ kind: "mass", base: 3000 });
    expect(parseSize("كبير")).toBeNull();
    expect(parsePackCount("6 حبات")).toBe(6);
    expect(parsePackCount("x3")).toBe(3);
    expect(parsePackCount("")).toBe(1);
  });
});

const observation = (
  overrides: Partial<MarketObservation>,
): MarketObservation => ({
  storeName: "متجر",
  url: "https://shop.example/p/1",
  priceAgorot: 1_200,
  sizeText: "1 لتر",
  packText: "",
  isOffer: false,
  deliveryFeeAgorot: null,
  checkedOn: "2026-12-19",
  pageDate: null,
  scope: "west_bank",
  ...overrides,
});

describe("market comparison filtering", () => {
  const today = new Date("2026-12-19T10:00:00Z");
  const target = { size: parseSize("1 لتر"), packCount: 1 };

  it("keeps only same size, same pack, dated prices from searched pages", () => {
    const searched = new Set(
      [
        "https://shop.example/p/1",
        "https://b.example/x",
        "https://c.example/y",
        "https://d.example/z",
        "https://e.example/old",
        "https://f.example/nodate",
      ].map(normalizeUrl),
    );
    const result = classifyObservations(
      target,
      [
        observation({}),
        observation({ url: "https://b.example/x", sizeText: "1000 مل" }),
        observation({ url: "https://c.example/y", sizeText: "2 لتر" }),
        observation({ url: "https://d.example/z", packText: "3 حبات" }),
        observation({ url: "https://e.example/old", pageDate: "2025-01-01" }),
        observation({ url: "https://f.example/nodate", checkedOn: "" }),
        observation({ url: "https://invented.example/p" }),
        observation({ url: "https://b.example/x", sizeText: "" }),
      ],
      { today, searchedUrls: searched },
    );
    expect(result.map((item) => item.exclusionReason)).toEqual([
      null,
      null,
      "different_size",
      "different_pack",
      "stale",
      "missing_date",
      "unverified_source",
      "unknown_size",
    ]);
  });

  it("says the market is not enough below two regular prices, and leaves offers out of the range", () => {
    const searched = new Set([
      normalizeUrl("https://shop.example/p/1"),
      normalizeUrl("https://b.example/x"),
    ]);
    const thin = summarizeMarket(
      classifyObservations(
        target,
        [
          observation({}),
          observation({
            url: "https://b.example/x",
            isOffer: true,
            priceAgorot: 800,
          }),
        ],
        { today, searchedUrls: searched },
      ),
    );
    expect(thin).toMatchObject({
      sufficient: false,
      medianAgorot: null,
      offerCount: 1,
    });

    const enough = summarizeMarket(
      classifyObservations(
        target,
        [
          observation({ priceAgorot: 1_000, deliveryFeeAgorot: 2_000 }),
          observation({ url: "https://b.example/x/", priceAgorot: 1_400 }),
        ],
        { today, searchedUrls: searched },
      ),
    );
    expect(enough).toMatchObject({
      sufficient: true,
      minAgorot: 1_000,
      maxAgorot: 1_400,
      medianAgorot: 1_200,
    });
  });

  it("searches by barcode first, otherwise by brand, name, size and pack", () => {
    expect(
      marketSearchQuery({ barcode: "7290000000001", nameAr: "س" }),
    ).toEqual({
      kind: "barcode",
      query: "7290000000001",
    });
    expect(
      marketSearchQuery({
        brand: "Fresh",
        nameAr: "منظف",
        size: "1 لتر",
        packCount: 2,
      }),
    ).toEqual({ kind: "name", query: "Fresh منظف 1 لتر 2 حبات" });
  });
});

describe("sell price suggestion", () => {
  const market = (median: number | null) => ({
    sufficient: median !== null,
    regularCount: median ? 3 : 0,
    offerCount: 0,
    minAgorot: median,
    maxAgorot: median,
    medianAgorot: median,
  });

  it("follows the market median, rounded to half a shekel", () => {
    expect(
      suggestSellPrice({ market: market(1_230), costAgorot: 800 }),
    ).toEqual({
      suggestedAgorot: 1_250,
      basis: "market",
    });
  });
  it("never suggests at or below the owner's cost", () => {
    expect(
      suggestSellPrice({ market: market(900), costAgorot: 1_000 }),
    ).toEqual({
      suggestedAgorot: 1_100,
      basis: "market_below_cost",
    });
  });
  it("uses the cost when the market is thin, and suggests nothing without either", () => {
    expect(
      suggestSellPrice({ market: market(null), costAgorot: 1_000 }),
    ).toEqual({
      suggestedAgorot: 1_250,
      basis: "cost",
    });
    expect(suggestSellPrice({ market: null, costAgorot: null })).toEqual({
      suggestedAgorot: null,
      basis: "none",
    });
  });
  it("leaves profit empty without a cost", () => {
    expect(profitPerUnit(1_500, 1_000)).toBe(500);
    expect(profitPerUnit(1_500, null)).toBeNull();
  });
});

describe("duplicate detection", () => {
  const catalog: CatalogEntry[] = [
    {
      domainId: "fresh-floor",
      nameAr: "منظّف أرضيات فريش",
      brand: "Fresh",
      archived: false,
      variants: [{ labelAr: "1 لتر", barcode: "7290001112223", size: "1 لتر" }],
    },
    {
      domainId: "other",
      nameAr: "سائل جلي",
      brand: null,
      archived: false,
      variants: [{ labelAr: "الافتراضي", barcode: null, size: null }],
    },
  ];

  it("matches by barcode", () => {
    expect(
      findDuplicates({ nameAr: "شيء آخر", barcode: "7290001112223" }, catalog),
    ).toEqual([
      {
        domainId: "fresh-floor",
        nameAr: "منظّف أرضيات فريش",
        reason: "barcode",
        archived: false,
      },
    ]);
  });
  it("matches by name and the same size, not by name with a different size", () => {
    expect(
      findDuplicates({ nameAr: "منظف أرضيات فريش", size: "1000 مل" }, catalog),
    ).toHaveLength(1);
    expect(
      findDuplicates({ nameAr: "منظف أرضيات فريش", size: "2 لتر" }, catalog),
    ).toEqual([]);
    expect(
      findDuplicates({ nameAr: "معطر جو", size: "1 لتر" }, catalog),
    ).toEqual([]);
  });
});

describe("weak isolation detection", () => {
  function mask(width: number, height: number, boxes: number[][]) {
    const data = new Uint8Array(width * height);
    for (const [left, top, w, h] of boxes)
      for (let y = top!; y < top! + h!; y += 1)
        for (let x = left!; x < left! + w!; x += 1) data[y * width + x] = 1;
    return data;
  }

  it("keeps the central product and drops a side object", () => {
    const data = mask(100, 100, [
      [30, 20, 40, 60],
      [0, 0, 8, 8],
    ]);
    const result = mainComponent(data, 100, 100);
    expect(result.area).toBe(2_400);
    expect(result.box).toEqual({ left: 30, top: 20, width: 40, height: 60 });
    expect(result.keep[0]).toBe(0);
    expect(assessIsolation({ width: 100, height: 100, result }).weak).toBe(
      false,
    );
  });

  it("flags a nearly empty, a full-frame and a crowded cut-out", () => {
    const tiny = mainComponent(mask(100, 100, [[50, 50, 3, 3]]), 100, 100);
    expect(
      assessIsolation({ width: 100, height: 100, result: tiny }).issues,
    ).toContain("too_small");
    const full = mainComponent(mask(100, 100, [[0, 0, 100, 100]]), 100, 100);
    const fullQuality = assessIsolation({
      width: 100,
      height: 100,
      result: full,
    });
    expect(fullQuality.issues).toEqual(
      expect.arrayContaining(["too_large", "cut_off"]),
    );
    const crowded = mainComponent(
      mask(100, 100, [
        [35, 20, 30, 60],
        [0, 10, 25, 70],
        [75, 10, 25, 70],
      ]),
      100,
      100,
    );
    expect(
      assessIsolation({ width: 100, height: 100, result: crowded }).issues,
    ).toContain("many_objects");
  });
});

describe("idempotent publish", () => {
  const item: IntakeItem = {
    id: "0f8fad5b-d9cb-469f-a165-70867728950e",
    status: "ready",
    photos: [
      {
        originalSrc: "/dev-product-images/a.webp",
        processedSrc: "/dev-product-images/b.webp",
        width: 1200,
        height: 1200,
        quality: null,
        use: "processed",
      },
    ],
    values: { nameAr: "منظف", categoryId: "home" },
    duplicates: [],
    costAgorot: 800,
    sellPriceAgorot: 1_200,
    stockQuantity: 5,
    publishedProductId: null,
  };

  function fakePorts() {
    const products = new Map<string, { variantId: string }>();
    const stockKeys = new Set<string>();
    const links = new Map<string, string>();
    const ports: PublishPorts = {
      findProduct: async (id) => products.get(id) ?? null,
      createProduct: vi.fn(async (id) => {
        if (products.has(id)) throw new Error("duplicate");
        products.set(id, { variantId: `${id}--default` });
      }),
      linkProduct: async (itemId, id) => {
        links.set(itemId, id);
      },
      addOpeningStock: vi.fn(async ({ idempotencyKey }) => {
        stockKeys.add(idempotencyKey);
      }),
      publishProduct: vi.fn(async () => undefined),
      markPublished: async () => undefined,
    };
    return { ports, products, stockKeys, links };
  }

  it("makes one product and one stock movement however often it runs", async () => {
    const { ports, products, stockKeys } = fakePorts();
    const first = await publishIntakeItem(item, ports);
    const second = await publishIntakeItem(item, ports);
    expect(first).toEqual({
      ok: true,
      domainId: intakeProductDomainId(item.id),
      created: true,
    });
    expect(second).toEqual({
      ok: true,
      domainId: intakeProductDomainId(item.id),
      created: false,
    });
    expect(products.size).toBe(1);
    expect(ports.createProduct).toHaveBeenCalledTimes(1);
    // The same key both times: the stock ledger replays it instead of adding stock again.
    expect(ports.addOpeningStock).toHaveBeenCalledTimes(2);
    expect(stockKeys).toEqual(new Set([intakeStockKey(item.id)]));
  });

  it("treats a parallel retry that already made the product as done", async () => {
    const { ports, products } = fakePorts();
    const racing: PublishPorts = {
      ...ports,
      findProduct: vi
        .fn()
        .mockResolvedValueOnce(null)
        .mockImplementation(async (id: string) => products.get(id) ?? null),
    };
    products.set(intakeProductDomainId(item.id), { variantId: "v" });
    const outcome = await publishIntakeItem(item, racing);
    expect(outcome).toMatchObject({ ok: true, created: false });
    expect(products.size).toBe(1);
  });

  it("refuses an item with missing data, unconfirmed duplicates or stock without cost", async () => {
    const { ports } = fakePorts();
    const outcome = await publishIntakeItem(
      {
        ...item,
        sellPriceAgorot: null,
        costAgorot: null,
        duplicates: [
          { domainId: "x", nameAr: "x", reason: "barcode", archived: false },
        ],
      },
      ports,
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.problems).toHaveLength(3);
    expect(ports.createProduct).not.toHaveBeenCalled();
  });
});
