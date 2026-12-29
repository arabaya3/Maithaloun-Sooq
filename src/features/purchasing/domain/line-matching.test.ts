import { describe, expect, it } from "vitest";

import {
  matchLine,
  matchTokens,
  similarity,
  type CatalogVariant,
} from "./line-matching";

const catalog: CatalogVariant[] = [
  {
    variantId: "fairy-1l",
    productName: "سائل جلي فيري",
    variantLabel: "1 لتر",
    sku: null,
    barcode: null,
  },
  {
    variantId: "fairy-500",
    productName: "سائل جلي فيري",
    variantLabel: "500 مل",
    sku: null,
    barcode: null,
  },
  {
    variantId: "clorox",
    productName: "كلوركس مبيض",
    variantLabel: null,
    sku: "CLX-4",
    barcode: "7290000000017",
  },
  {
    variantId: "tissue",
    productName: "محارم فاين",
    variantLabel: null,
    sku: null,
    barcode: null,
  },
];

describe("invoice line matching", () => {
  it("normalises sizes and splits numbers from units", () => {
    expect(matchTokens("فيري 1ل")).toEqual(["فيري", "1", "l"]);
    expect(matchTokens("الجلي 500ml")).toEqual(["جلي", "500", "ml"]);
  });

  it("preselects a supplier spelling that is clearly one product and size", () => {
    const match = matchLine(
      { name: "فيري سائل الجلي 1 ليتر" },
      catalog,
      new Map(),
    );
    expect(match.status).toBe("matched");
    expect(match.method).toBe("fuzzy");
    expect(match.variantId).toBe("fairy-1l");
  });

  it("offers choices instead of guessing when the size is missing", () => {
    const match = matchLine({ name: "سائل جلى فيرى" }, catalog, new Map());
    expect(match.status).toBe("suggested");
    expect(match.variantId).toBeNull();
    expect(match.candidates.map((item) => item.variantId)).toEqual(
      expect.arrayContaining(["fairy-1l", "fairy-500"]),
    );
  });

  it("uses a saved supplier alias before fuzzy scoring", () => {
    const match = matchLine(
      { name: "مناديل ناعمة" },
      catalog,
      new Map([["مناديل ناعمه", "tissue"]]),
    );
    expect(match).toMatchObject({
      status: "matched",
      method: "supplier_alias",
      variantId: "tissue",
    });
  });

  it("matches identifiers first and leaves unknown products unmatched", () => {
    expect(
      matchLine({ name: "x", barcode: "٧٢٩٠٠٠٠٠٠٠٠١٧" }, catalog, new Map())
        .variantId,
    ).toBe("clorox");
    expect(
      matchLine({ name: "x", sku: "clx 4" }, catalog, new Map()).method,
    ).toBe("sku");
    expect(
      matchLine({ name: "معجون أسنان سيجنال" }, catalog, new Map()).status,
    ).toBe("unmatched");
  });

  it("matches brand names written in Arabic letters to Latin catalog names", () => {
    const floor: CatalogVariant[] = ["Smart", "Musk", "Lilac"].map((brand) => ({
      variantId: brand,
      productName: `منظف أرضيات ${brand}`,
      variantLabel: null,
      sku: null,
      barcode: null,
    }));
    for (const [written, expected] of [
      ["منظف ارضيات مسك", "Musk"],
      ["منظف ارضيات سمارت", "Smart"],
      ["منظف ارضيات ليلك", "Lilac"],
    ]) {
      const match = matchLine({ name: written! }, floor, new Map());
      expect(match.variantId).toBe(expected);
    }
    expect(similarity("سايل جلي عرعر", "سائل جلي Arar")).toBeGreaterThan(88);
    expect(similarity("مبيض دولفين", "مبيض Dolphin")).toBeGreaterThan(88);
  });
});
