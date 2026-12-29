import { describe, expect, it } from "vitest";

import {
  buildPhotoSaleLines,
  catalogPromptList,
  photoSaleDraft,
  photoSaleRecognitionSchema,
  type PhotoSaleCatalogVariant,
  type PhotoSaleRecognition,
} from "./photo-sale";
import { buildSalePayload } from "./sale-draft";

const catalog: PhotoSaleCatalogVariant[] = [
  {
    variantId: "v-fairy",
    productName: "سائل جلي فيري",
    variantLabel: "1 لتر",
    sku: null,
    barcode: null,
    priceAgorot: 1200,
  },
  {
    variantId: "v-fairy-small",
    productName: "سائل جلي فيري",
    variantLabel: "500 مل",
    sku: null,
    barcode: null,
    priceAgorot: 700,
  },
  {
    variantId: "v-clorox",
    productName: "كلوركس مبيض",
    variantLabel: null,
    sku: null,
    barcode: null,
    priceAgorot: 900,
  },
];

function item(
  patch: Partial<PhotoSaleRecognition["items"][number]>,
): PhotoSaleRecognition["items"][number] {
  return {
    readName: "",
    size: "",
    catalogRef: 0,
    quantity: 1,
    confidence: 0.9,
    photo: 1,
    ...patch,
  };
}

describe("photo sale recognition", () => {
  it("numbers the catalog from 1 for the model", () => {
    expect(catalogPromptList(catalog).split("\n")[0]).toBe(
      "1. سائل جلي فيري — 1 لتر",
    );
  });

  it("preselects a confident pick that the printed name supports", () => {
    const [line] = buildPhotoSaleLines(
      {
        items: [
          item({
            readName: "فيري سائل جلي",
            size: "1 لتر",
            catalogRef: 1,
            quantity: 3,
          }),
        ],
        warnings: [],
      },
      catalog,
    );
    expect(line).toMatchObject({
      variantId: "v-fairy",
      status: "matched",
      quantity: 3,
      unitPriceAgorot: 1200,
    });
  });

  it("asks to check a low-confidence pick instead of trusting it", () => {
    const [line] = buildPhotoSaleLines(
      {
        items: [item({ readName: "فيري", catalogRef: 2, confidence: 0.5 })],
        warnings: [],
      },
      catalog,
    );
    expect(line?.status).toBe("check");
    expect(line?.confidence).toBeLessThan(70);
  });

  it("does not trust a confident pick the printed name contradicts", () => {
    const [line] = buildPhotoSaleLines(
      {
        items: [
          item({ readName: "Persil gel", catalogRef: 3, confidence: 0.95 }),
        ],
        warnings: [],
      },
      catalog,
    );
    expect(line?.status).toBe("check");
  });

  it("flags an unknown product and never guesses it silently", () => {
    const [line] = buildPhotoSaleLines(
      {
        items: [item({ readName: "Dettol spray", catalogRef: 0 })],
        warnings: [],
      },
      catalog,
    );
    expect(line).toMatchObject({ variantId: null, status: "unmatched" });
  });

  it("ignores a catalog number outside the list", () => {
    const [line] = buildPhotoSaleLines(
      { items: [item({ readName: "xyz", catalogRef: 99 })], warnings: [] },
      catalog,
    );
    expect(line?.variantId).toBeNull();
  });

  it("matches a misspelt name by fuzzy similarity but asks to check it", () => {
    const [line] = buildPhotoSaleLines(
      {
        items: [item({ readName: "كلوركس مبيظ", catalogRef: 0 })],
        warnings: [],
      },
      catalog,
    );
    expect(line).toMatchObject({ variantId: "v-clorox", status: "check" });
  });

  it("merges the same product seen in two photos", () => {
    const lines = buildPhotoSaleLines(
      {
        items: [
          item({
            readName: "كلوركس مبيض",
            catalogRef: 3,
            quantity: 1,
            photo: 1,
          }),
          item({ readName: "كلوركس", catalogRef: 3, quantity: 2, photo: 2 }),
        ],
        warnings: [],
      },
      catalog,
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ quantity: 3, photos: [1, 2] });
  });

  it("rejects model output with an invalid quantity", () => {
    expect(
      photoSaleRecognitionSchema.safeParse({
        items: [item({ quantity: 0 })],
        warnings: [],
      }).success,
    ).toBe(false);
  });
});

describe("photo sale draft", () => {
  it("cannot be posted while a product is unknown", () => {
    const lines = buildPhotoSaleLines(
      {
        items: [
          item({ readName: "كلوركس مبيض", catalogRef: 3, quantity: 2 }),
          item({ readName: "Dettol spray", catalogRef: 0 }),
        ],
        warnings: [],
      },
      catalog,
    );
    const draft = photoSaleDraft(lines, catalog);
    expect(draft.lines[0]).toMatchObject({
      variantId: "v-clorox",
      quantity: "2",
      unitPrice: "9.00",
    });
    expect(draft.lines[1]?.photoNote?.status).toBe("unmatched");
    const built = buildSalePayload(draft, {
      idempotencyKey: "k",
      source: "assistant",
    });
    expect(built.payload).toBeNull();

    draft.lines = draft.lines.slice(0, 1);
    const ok = buildSalePayload(draft, {
      idempotencyKey: "k",
      source: "assistant",
    });
    expect(ok.payload?.lines).toEqual([
      { variantId: "v-clorox", quantityMilli: 2000, unitPriceAgorot: 900 },
    ]);
    expect(ok.payload?.paidAgorot).toBe(1800);
  });

  it("uses the default selling unit price like the manual form", () => {
    const [line] = buildPhotoSaleLines(
      {
        items: [item({ readName: "كلوركس مبيض", catalogRef: 3 })],
        warnings: [],
      },
      catalog,
    );
    const draft = photoSaleDraft(
      [line!],
      [
        {
          variantId: "v-clorox",
          priceAgorot: 900,
          sellingUnits: [{ id: "u-pack", priceAgorot: 2500, isDefault: true }],
        },
      ],
    );
    expect(draft.lines[0]).toMatchObject({
      sellingUnitId: "u-pack",
      unitPrice: "25.00",
    });
  });
});
