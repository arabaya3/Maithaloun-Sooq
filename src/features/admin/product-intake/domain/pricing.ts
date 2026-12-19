import type { MarketSummary } from "./market";

/** Markup over the owner's cost when the market gives nothing to compare with. */
export const COST_ONLY_MARKUP = 1.25;
/** The least margin kept when the market median is at or below the cost. */
export const MIN_MARKUP = 1.1;

export type PriceBasis = "market" | "market_below_cost" | "cost" | "none";

export interface PriceSuggestion {
  suggestedAgorot: number | null;
  basis: PriceBasis;
}

const roundHalfShekel = (agorot: number) => Math.round(agorot / 50) * 50;
const ceilHalfShekel = (agorot: number) => Math.ceil(agorot / 50) * 50;

/**
 * A starting sell price for the owner to accept or change; never shown as a market price. It follows
 * the market median when there is enough evidence, never sits at or below the typed cost, and is empty
 * when there is neither evidence nor a cost.
 */
export function suggestSellPrice(input: {
  market: MarketSummary | null;
  costAgorot: number | null;
}): PriceSuggestion {
  const cost =
    input.costAgorot && input.costAgorot > 0 ? input.costAgorot : null;
  const median = input.market?.sufficient ? input.market.medianAgorot : null;
  if (median) {
    const price = Math.max(50, roundHalfShekel(median));
    if (cost !== null && price <= cost)
      return {
        suggestedAgorot: ceilHalfShekel(cost * MIN_MARKUP),
        basis: "market_below_cost",
      };
    return { suggestedAgorot: price, basis: "market" };
  }
  if (cost !== null)
    return {
      suggestedAgorot: ceilHalfShekel(cost * COST_ONLY_MARKUP),
      basis: "cost",
    };
  return { suggestedAgorot: null, basis: "none" };
}

/** Profit per piece from the owner's cost; empty while the cost or the price is missing. */
export function profitPerUnit(
  sellAgorot: number | null,
  costAgorot: number | null,
): number | null {
  if (!sellAgorot || !costAgorot || sellAgorot <= 0 || costAgorot <= 0)
    return null;
  return sellAgorot - costAgorot;
}
