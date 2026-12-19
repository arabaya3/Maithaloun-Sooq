export const ACTIVE_SERVICE_AREA_CODE = "maythalun" as const;
export const ACTIVE_SERVICE_AREA_NAME_AR = "ميثلون" as const;
export const FREE_DELIVERY_THRESHOLD_AGOROT = 10000;
export const STANDARD_DELIVERY_FEE_AGOROT = 500;

/** «استلام» from the shop is always free; «توصيل» follows the fee and the free-delivery threshold. */
export const fulfillmentMethods = ["delivery", "pickup"] as const;
export type FulfillmentMethod = (typeof fulfillmentMethods)[number];

/**
 * The threshold is checked against the products total after offers (what the customer pays for
 * products) and starts at exactly 100 ₪. Pickup costs nothing whatever the order value.
 */
export function calculateDeliveryFeeAgorot(
  merchandiseSubtotalAgorot: number,
  method: FulfillmentMethod = "delivery",
): number {
  if (
    !Number.isInteger(merchandiseSubtotalAgorot) ||
    merchandiseSubtotalAgorot < 0
  ) {
    throw new RangeError("Invalid merchandise subtotal");
  }

  if (method === "pickup") return 0;
  return merchandiseSubtotalAgorot >= FREE_DELIVERY_THRESHOLD_AGOROT
    ? 0
    : STANDARD_DELIVERY_FEE_AGOROT;
}

export function amountUntilFreeDeliveryAgorot(
  merchandiseSubtotalAgorot: number,
): number {
  if (
    !Number.isInteger(merchandiseSubtotalAgorot) ||
    merchandiseSubtotalAgorot < 0
  ) {
    throw new RangeError("Invalid merchandise subtotal");
  }

  if (merchandiseSubtotalAgorot >= FREE_DELIVERY_THRESHOLD_AGOROT) {
    return 0;
  }

  return FREE_DELIVERY_THRESHOLD_AGOROT - merchandiseSubtotalAgorot;
}

export function isActiveServiceAreaCode(code: string): boolean {
  return code === ACTIVE_SERVICE_AREA_CODE;
}
