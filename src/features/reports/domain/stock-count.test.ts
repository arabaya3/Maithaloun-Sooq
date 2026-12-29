import { describe, expect, it } from "vitest";

import { summarizeStockCount } from "./stock-count";

describe("stock count summary", () => {
  it("adds up on-hand units, cost value and value at sale price", () => {
    const summary = summarizeStockCount(
      [
        // 12 pieces at 7.50 ₪ carried cost 60 ₪.
        {
          onHandMilli: 12_000,
          stockValueAgorot: 6_000,
          salePriceAgorot: 750,
          status: "ok",
        },
        // 2.5 kg at 4.00 ₪ a kg, carried at 7 ₪.
        {
          onHandMilli: 2_500,
          stockValueAgorot: 700,
          salePriceAgorot: 400,
          status: "low",
        },
        // On hand but never costed: counted, valued at sale price, not at cost.
        {
          onHandMilli: 3_000,
          stockValueAgorot: null,
          salePriceAgorot: 1_000,
          status: "ok",
        },
        {
          onHandMilli: 0,
          stockValueAgorot: 0,
          salePriceAgorot: 900,
          status: "out",
        },
      ],
      [],
    );
    expect(summary).toMatchObject({
      trackedItems: 4,
      inStockItems: 3,
      lowItems: 1,
      outItems: 1,
      unitsOnHandMilli: 17_500,
      costValueAgorot: 6_700,
      uncostedItems: 1,
      retailValueAgorot: 9_000 + 1_000 + 3_000,
    });
  });

  it("splits count corrections into found and missing and totals write-offs", () => {
    const summary = summarizeStockCount(
      [],
      [
        { reason: "correction", qtyDeltaMilli: 2_000, valueDeltaAgorot: 800 },
        {
          reason: "correction",
          qtyDeltaMilli: -3_000,
          valueDeltaAgorot: -1_500,
        },
        { reason: "correction", qtyDeltaMilli: -1_000, valueDeltaAgorot: -500 },
        { reason: "damaged", qtyDeltaMilli: -1_000, valueDeltaAgorot: -450 },
        { reason: "expired", qtyDeltaMilli: -2_000, valueDeltaAgorot: -900 },
      ],
    );
    expect(summary.corrections).toEqual({
      count: 3,
      foundMilli: 2_000,
      foundValueAgorot: 800,
      missingMilli: 4_000,
      missingValueAgorot: 2_000,
    });
    expect(summary.writeOffs).toEqual({
      count: 2,
      quantityMilli: 3_000,
      valueAgorot: 1_350,
    });
  });
});
