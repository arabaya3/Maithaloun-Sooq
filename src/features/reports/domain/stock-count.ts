import { lineTotalAgorot } from "@/shared/lib/money-math";

export interface StockCountItem {
  onHandMilli: number;
  // Carried cost of what is on hand; null when no cost was ever recorded.
  stockValueAgorot: number | null;
  // Current price of one base unit.
  salePriceAgorot: number;
  status: string;
}

// One stock movement recorded in the period for a count correction or a write-off.
export interface StockCountMovement {
  reason: "correction" | "damaged" | "expired";
  qtyDeltaMilli: number;
  valueDeltaAgorot: number;
}

export interface StockCountSummary {
  trackedItems: number;
  inStockItems: number;
  lowItems: number;
  outItems: number;
  unitsOnHandMilli: number;
  costValueAgorot: number;
  // Items with stock on hand but no recorded cost; their cost is not in costValueAgorot.
  uncostedItems: number;
  retailValueAgorot: number;
  corrections: {
    count: number;
    foundMilli: number;
    foundValueAgorot: number;
    missingMilli: number;
    missingValueAgorot: number;
  };
  writeOffs: { count: number; quantityMilli: number; valueAgorot: number };
}

// The count summary uses only recorded stock and recorded movements; nothing is estimated.
export function summarizeStockCount(
  items: readonly StockCountItem[],
  movements: readonly StockCountMovement[],
): StockCountSummary {
  const summary: StockCountSummary = {
    trackedItems: items.length,
    inStockItems: 0,
    lowItems: 0,
    outItems: 0,
    unitsOnHandMilli: 0,
    costValueAgorot: 0,
    uncostedItems: 0,
    retailValueAgorot: 0,
    corrections: {
      count: 0,
      foundMilli: 0,
      foundValueAgorot: 0,
      missingMilli: 0,
      missingValueAgorot: 0,
    },
    writeOffs: { count: 0, quantityMilli: 0, valueAgorot: 0 },
  };
  for (const item of items) {
    if (item.status === "low") summary.lowItems += 1;
    if (item.status === "out") summary.outItems += 1;
    if (item.onHandMilli <= 0) continue;
    summary.inStockItems += 1;
    summary.unitsOnHandMilli += item.onHandMilli;
    if (item.stockValueAgorot === null) summary.uncostedItems += 1;
    else summary.costValueAgorot += item.stockValueAgorot;
    summary.retailValueAgorot += lineTotalAgorot(
      item.onHandMilli,
      item.salePriceAgorot,
    );
  }
  for (const movement of movements) {
    if (movement.reason === "correction") {
      const { corrections } = summary;
      corrections.count += 1;
      if (movement.qtyDeltaMilli >= 0) {
        corrections.foundMilli += movement.qtyDeltaMilli;
        corrections.foundValueAgorot += movement.valueDeltaAgorot;
      } else {
        corrections.missingMilli += -movement.qtyDeltaMilli;
        corrections.missingValueAgorot += -movement.valueDeltaAgorot;
      }
    } else {
      summary.writeOffs.count += 1;
      summary.writeOffs.quantityMilli += -movement.qtyDeltaMilli;
      summary.writeOffs.valueAgorot += -movement.valueDeltaAgorot;
    }
  }
  return summary;
}
