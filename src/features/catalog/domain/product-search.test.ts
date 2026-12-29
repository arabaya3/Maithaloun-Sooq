import { describe, expect, it } from "vitest";

import {
  MockProductRepository,
  withDefaultVariant,
} from "@/test/mock-product-repository";

import type { Product } from "./product";
import {
  filterProducts,
  normalizeSearchText,
  searchProducts,
} from "./product-search";
import { editDistance, tokenize, wordForms } from "./search-text";

describe("search text", () => {
  it("normalizes whitespace, Arabic variants, digits and Latin case", () => {
    expect(normalizeSearchText("  مُنظّف   عام  ")).toBe("منظف عام");
    expect(normalizeSearchText("SECRET")).toBe("secret");
    expect(normalizeSearchText("أرضيات")).toBe("ارضيات");
    expect(normalizeSearchText("فوطة مسؤول شاطئ")).toBe("فوطه مسوول شاطي");
    expect(normalizeSearchText("مصطفـــى")).toBe("مصطفي");
    expect(normalizeSearchText("٤٫٥ ۷۲")).toBe("4.5 72");
  });

  it("splits on punctuation and keeps decimals", () => {
    expect(tokenize("أكواب برايم – ٥٠ كوب (4.5%)")).toEqual([
      "اكواب",
      "برايم",
      "50",
      "كوب",
      "4.5",
    ]);
  });

  it("strips the article, a leading و/ب/ل and plural endings", () => {
    expect(wordForms("البركان")).toContain("بركان");
    expect(wordForms("للاطفال")).toContain("اطفال");
    expect(wordForms("والفواكه")).toContain("فواكه");
    expect(wordForms("بالليمون")).toContain("ليمون");
    expect(wordForms("منظفات")).toContain("منظف");
    expect(wordForms("فوطه")).toContain("فوط");
    expect(wordForms("ليف")).toEqual(["ليف"]);
    expect(wordForms("tissues")).toContain("tissue");
  });

  it("counts edits with adjacent swaps and stops past the budget", () => {
    expect(editDistance("finish", "finsih", 2)).toBe(1);
    expect(editDistance("شامبو", "شمبو", 1)).toBe(1);
    expect(editDistance("abc", "xyz", 1)).toBe(2);
  });
});

// A slice of the live catalog names (December 2026).
const catalog: Product[] = [
  [
    "dish-fairy",
    "سائل جلي فيري (FAIRY) - بعدة روائح واحجام",
    "kitchen",
    "Fairy",
  ],
  [
    "dish-arar",
    "سائل جلي عرار 2X بقوة مضاعفة – برائحة الليمون – 4 لتر",
    "kitchen",
    "Arar",
  ],
  [
    "finish-tabs",
    "أقراص غسالة الصحون فينيش كوانتوم باوربول برائحة الليمون – 45 او 72 قرص",
    "kitchen",
    "Finish",
  ],
  [
    "finish-salt",
    "ملح غسالة الصحون فينيش الأصلي – وزن 2 كغم.",
    "kitchen",
    "Finish",
  ],
  [
    "dolphin",
    "كلور دولفين Dolphin – مبيض ومعقم متعدد الاستخدامات بتركيز 4.5% – 4 لتر",
    "laundry",
    "Dolphin",
  ],
  ["bumble", "حفاضات بامبل جامبو بعدة احجام", "baby", undefined],
  [
    "pampers-wipes",
    "مناديل مبللة للأطفال بامبرز فريش كلين – Pampers Fresh Clean Baby Wipes – 52 منديل.",
    "baby",
    "Pampers",
  ],
  ["soft-clean", "محارم سوفت كلين – 4 طبقات، 10 عبوات", "paper", "Soft Clean"],
  ["cups", "أكواب برايم البلاستيكية – ٥٠ كوب", "home", undefined],
  ["loyal-air", "معطر الجو لويال بعدة روائح", "home", "LOYAL"],
  ["sponge", "ليف جلي كلين اب احجام مختلفة", "tools", undefined],
  ["wire", "سلك جلي برازيلي – ٥ قطع", "tools", undefined],
  ["clear-shampoo", "شامبو كلير للرجال ضد القشرة - 360 مل", "care", "Clear"],
  ["head", "شامبو هيد آند شولدرز ضد القشرة - 625 مل", "care", "Head "],
  [
    "ariel",
    "مسحوق غسيل أريال برائحة الورد الأبيض – 7 كيلو",
    "laundry",
    "Ariel",
  ],
  ["borkan-glass", "منظف وملمع الزجاج البركان – (700 مل)", "home", "ALBORKAN"],
  [
    "harpic",
    "هاربيك Power Plus – تنظيف وتعقيم المراحيض",
    "bathroom",
    undefined,
  ],
  [
    "secret",
    "هوم سيكرت Home Secret – منظف عام متعدد الاستخدامات (General Cleaner) – 750 مل",
    "home",
    "Home Secret",
  ],
  [
    "pads",
    "فوط صحية أولويز ماكسي سوبر بلس(يونيبال) – 18 فوطة",
    "care",
    undefined,
  ],
  [
    "bags",
    "أكياس نفايات سوداء قوية ومتينة – 1.2 كغم – مقاس 75×90 سم",
    "home",
    undefined,
  ],
].map(([id, nameAr, categoryId, brand], index) =>
  withDefaultVariant({
    id: id!,
    slug: id!,
    nameAr: nameAr!,
    ...(brand ? { brand } : {}),
    priceAgorot: 1000 + index,
    categoryId: categoryId!,
    image: { kind: "placeholder", variant: "general-cleaner" },
    availability: "available",
    detailsStatus: "verified",
  }),
);

const categories = [
  { code: "kitchen", nameAr: "المطبخ والجلي", nameEn: "Kitchen" },
  { code: "baby", nameAr: "الأطفال", nameEn: "Baby" },
  { code: "paper", nameAr: "الورقيات والمناديل", nameEn: "Paper" },
];

function ids(query: string, categoryId = "all") {
  return searchProducts(catalog, {
    query,
    categoryId,
    categories,
  }).products.map((product) => product.id);
}
function top(query: string) {
  return ids(query)[0];
}
function match(query: string) {
  return searchProducts(catalog, { query, categoryId: "all", categories })
    .match;
}

describe("product search on the real catalog", () => {
  it.each([
    ["فيري", "dish-fairy"],
    ["fairy", "dish-fairy"],
    ["فيرى", "dish-fairy"],
    ["فيرري", "dish-fairy"],
    ["عرار", "dish-arar"],
    ["ARAR", "dish-arar"],
    ["دولفين", "dolphin"],
    ["dolfin", "dolphin"],
    ["كلوركس", "dolphin"],
    ["كلور", "dolphin"],
    ["مبيض", "dolphin"],
    ["اريال", "ariel"],
    ["ariel", "ariel"],
    ["اريل", "ariel"],
    ["هاربك", "harpic"],
    ["harpic", "harpic"],
    ["lowal", "loyal-air"],
    ["لويال", "loyal-air"],
    ["fresheners", "loyal-air"],
    ["هيد اند شولدرز", "head"],
    ["head shoulders", "head"],
    ["كلير", "clear-shampoo"],
    ["clear shampoo", "clear-shampoo"],
    ["شمبو كلير", "clear-shampoo"],
    ["سيكرت", "secret"],
    ["البركان زجاج", "borkan-glass"],
    ["بركان", "borkan-glass"],
    ["alborkan", "borkan-glass"],
    ["اولويز", "pads"],
    ["شنط زبالة", "bags"],
  ])("«%s» finds %s first", (query, id) => {
    expect(top(query)).toBe(id);
  });

  it("bridges brands across scripts and typos", () => {
    for (const query of ["finish", "فينيش", "فنش", "finsh", "فينش", "FINISH"]) {
      expect(ids(query).slice(0, 2).sort()).toEqual([
        "finish-salt",
        "finish-tabs",
      ]);
    }
  });

  it("finds products by everyday words", () => {
    expect(ids("صحون")).toEqual(
      expect.arrayContaining(["finish-tabs", "finish-salt"]),
    );
    expect(ids("جلي")).toEqual(
      expect.arrayContaining(["dish-fairy", "dish-arar", "sponge", "wire"]),
    );
    expect(ids("مناديل")).toEqual(
      expect.arrayContaining(["soft-clean", "pampers-wipes"]),
    );
    expect(ids("كلينكس")).toContain("soft-clean");
    expect(ids("محارم")).toContain("pampers-wipes");
    expect(ids("حفاضات").slice(0, 2)).toContain("bumble");
    expect(ids("حفاض")).toContain("bumble");
    expect(ids("بامبرز")).toEqual(
      expect.arrayContaining(["pampers-wipes", "bumble"]),
    );
    expect(ids("كاسات")).toEqual(["cups"]);
    expect(ids("كبايات")).toEqual(["cups"]);
    expect(ids("ليفة")).toEqual(expect.arrayContaining(["sponge", "wire"]));
    expect(ids("سلك")).toEqual(expect.arrayContaining(["wire", "sponge"]));
    expect(ids("فوطه")).toContain("pads");
    expect(ids("معطر")).toContain("loyal-air");
    expect(ids("مرحاض")).toContain("harpic");
  });

  it("forgives misspellings of product words", () => {
    expect(top("شامبوو")).toMatch(/shampoo|head/);
    expect(ids("منضف")).toEqual(
      expect.arrayContaining(["secret", "borkan-glass"]),
    );
    expect(top("مسحوق غسل")).toBe("ariel");
    expect(top("سايل جلي عرار")).toBe("dish-arar");
    expect(top("حفاظات")).toBe("bumble");
  });

  it("uses category names and Arabic-Indic numbers", () => {
    expect(ids("الأطفال")).toEqual(
      expect.arrayContaining(["bumble", "pampers-wipes"]),
    );
    expect(top("٧٢ قرص")).toBe("finish-tabs");
  });

  it("puts name matches ahead of description or category matches", () => {
    const list = ids("جلي");
    expect(list.indexOf("dish-fairy")).toBeLessThan(
      list.indexOf("finish-salt") === -1
        ? Infinity
        : list.indexOf("finish-salt"),
    );
    expect(ids("سائل جلي")[0]).toMatch(/^dish-/);
  });

  it("keeps exact results tight: a brand search does not drag in other brands", () => {
    expect(ids("عرار")).toEqual(["dish-arar"]);
    expect(ids("dolphin")).toEqual(["dolphin"]);
    expect(match("عرار")).toBe("exact");
  });

  it("falls back to the closest products when no product matches every word", () => {
    const result = searchProducts(catalog, {
      query: "فيري سيارات",
      categoryId: "all",
      categories,
    });
    expect(result.match).toBe("closest");
    expect(result.products[0]!.id).toBe("dish-fairy");
    expect(
      filterProducts(catalog, { query: "فيري سيارات", categoryId: "all" }),
    ).toEqual([]);
  });

  it("says none when nothing resembles the query", () => {
    expect(match("zzzz qqqq")).toBe("none");
  });

  it("returns everything in the category without a query", () => {
    const result = searchProducts(catalog, {
      query: "  ",
      categoryId: "kitchen",
    });
    expect(result.match).toBe("all");
    expect(result.products).toHaveLength(4);
  });

  it("respects the category filter", () => {
    expect(ids("فينيش", "laundry")).not.toContain("finish-tabs");
    expect(ids("كلور", "laundry")).toEqual(["dolphin"]);
  });

  it("stays fast on a 500-product catalog", () => {
    const big = Array.from({ length: 25 }, () => catalog).flat();
    const start = performance.now();
    for (const query of ["فنيش", "شمبو كلير", "كبايات", "pampers"]) {
      searchProducts(big, { query, categoryId: "all", categories });
    }
    expect(performance.now() - start).toBeLessThan(400);
  });
});

describe("product search on the fixture repository", () => {
  it("finds Arabic and Latin terms and combines category filtering", async () => {
    const products = await new MockProductRepository().list();

    expect(
      filterProducts(products, { query: "secret", categoryId: "all" }),
    ).toHaveLength(1);
    expect(
      filterProducts(products, { query: "مزيل دهون", categoryId: "all" }),
    ).toHaveLength(2);
    expect(
      filterProducts(products, { query: "ArAr", categoryId: "kitchen" }),
    ).toHaveLength(1);
    expect(
      filterProducts(products, { query: "ArAr", categoryId: "laundry" }),
    ).toHaveLength(0);
  });
});
