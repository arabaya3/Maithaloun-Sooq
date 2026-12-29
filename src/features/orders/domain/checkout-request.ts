import { z } from "zod";

import { MAX_CART_QUANTITY } from "@/features/cart/cart-store";
import { productIdSchema } from "@/features/catalog/domain/product";
import { variantDomainIdSchema } from "@/features/catalog/domain/product-variant";
import {
  MAX_UNITS_PER_SALE,
  sellingUnitIdSchema,
} from "@/features/catalog/domain/selling-unit";
import {
  ACTIVE_SERVICE_AREA_CODE,
  fulfillmentMethods,
} from "@/features/delivery/delivery-policy";

import {
  isPlainDeliveryAddress,
  isValidCustomerFullName,
  normalizeContactWhitespace,
} from "./customer-contact";
import {
  WHATSAPP_COUNTRY_CODES,
  normalizeWhatsAppPhone,
  type WhatsAppCountryCode,
} from "./phone";
import { checkoutChannels, type CheckoutChannel } from "./whatsapp-order";

const optionalTrimmedString = (maximumLength: number, tooLong: string) =>
  z.preprocess(
    (value) =>
      typeof value === "string" && value.trim() === "" ? undefined : value,
    z.string().trim().max(maximumLength, tooLong).optional(),
  );

export const checkoutItemSchema = z
  .object({
    productId: productIdSchema,
    variantId: variantDomainIdSchema,
    // The way of buying. Clients from before selling units send neither field and buy single pieces.
    sellingUnitId: sellingUnitIdSchema.nullable().optional(),
    // Only compared with the server value to detect a unit that changed; never used for stock or price.
    unitsPerSale: z.number().int().min(1).max(MAX_UNITS_PER_SALE).optional(),
    quantity: z
      .number()
      .int()
      .min(1, "الكمية غير صالحة.")
      .max(MAX_CART_QUANTITY, "تجاوزت الكمية الحد المسموح."),
  })
  .strict();

export const checkoutRequestSchema = z
  .object({
    idempotencyKey: z.uuid({ error: "تعذّر التحقق من محاولة الطلب." }),
    customerName: z
      .string()
      .max(120, "الاسم أطول من المسموح.")
      .transform(normalizeContactWhitespace)
      .pipe(
        z
          .string()
          .min(2, "أدخل الاسم الكامل.")
          .max(100, "الاسم أطول من المسموح."),
      ),
    whatsappCountryCode: z.enum(WHATSAPP_COUNTRY_CODES, {
      error: "اختر مفتاح الدولة.",
    }),
    whatsappNationalNumber: z
      .string()
      .trim()
      .min(7, "أدخل رقم واتساب صالح.")
      .max(24, "رقم الواتساب أطول من المسموح."),
    serviceAreaCode: z
      .string()
      .optional()
      .transform((value) => value ?? ACTIVE_SERVICE_AREA_CODE),
    // Optional: the storefront no longer asks for it; the store agrees the place on WhatsApp.
    deliveryAddress: z.preprocess(
      (value) =>
        typeof value === "string" && value.trim() === "" ? undefined : value,
      z
        .string()
        .max(600, "العنوان أطول من المسموح.")
        .transform(normalizeContactWhitespace)
        .pipe(
          z
            .string()
            .min(8, "أدخل العنوان بالتفصيل أو أقرب نقطة دالة.")
            .max(500, "العنوان أطول من المسموح."),
        )
        .optional(),
    ),
    landmark: optionalTrimmedString(150, "أقرب معلم أطول من المسموح."),
    customerNote: optionalTrimmedString(500, "ملاحظة الطلب أطول من المسموح."),
    checkoutChannel: z.enum(checkoutChannels).default("web"),
    // Older clients send nothing and get delivery, as before.
    fulfillmentMethod: z.enum(fulfillmentMethods).default("delivery"),
    paymentMethod: z.literal("cash_on_delivery"),
    honeypot: z.string().max(200).default(""),
    items: z
      .array(checkoutItemSchema)
      .min(1, "أضف منتجاً واحداً على الأقل.")
      .max(50, "تجاوزت السلة الحد المسموح."),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.serviceAreaCode !== ACTIVE_SERVICE_AREA_CODE) {
      context.addIssue({
        code: "custom",
        path: ["serviceAreaCode"],
        message: "التوصيل متاح حالياً داخل ميثلون فقط.",
      });
    }
    const keys = value.items.map(
      (item) =>
        `${item.productId}::${item.variantId}::${item.sellingUnitId ?? "single"}`,
    );
    if (new Set(keys).size !== keys.length) {
      context.addIssue({
        code: "custom",
        path: ["items"],
        message: "تحتوي السلة على منتجات مكررة.",
      });
    }
    if (!isValidCustomerFullName(value.customerName)) {
      context.addIssue({
        code: "custom",
        path: ["customerName"],
        message: "أدخل اسماً صالحاً.",
      });
    }
    if (value.landmark && !isPlainDeliveryAddress(value.landmark)) {
      context.addIssue({
        code: "custom",
        path: ["landmark"],
        message: "أدخل أقرب معلم كنص عادي فقط.",
      });
    }
    if (
      value.deliveryAddress &&
      !isPlainDeliveryAddress(value.deliveryAddress)
    ) {
      context.addIssue({
        code: "custom",
        path: ["deliveryAddress"],
        message: "أدخل العنوان كنص عادي فقط.",
      });
    }
  })
  .transform((value, context) => {
    const whatsappPhoneE164 = normalizeWhatsAppPhone(
      value.whatsappCountryCode as WhatsAppCountryCode,
      value.whatsappNationalNumber,
    );
    if (!whatsappPhoneE164) {
      context.addIssue({
        code: "custom",
        path: ["whatsappNationalNumber"],
        message: "رقم الواتساب غير صالح.",
      });
      return z.NEVER;
    }

    return {
      idempotencyKey: value.idempotencyKey,
      customerName: value.customerName,
      whatsappCountryCode: value.whatsappCountryCode,
      whatsappNationalNumber: value.whatsappNationalNumber,
      whatsappPhoneE164,
      serviceAreaCode: ACTIVE_SERVICE_AREA_CODE,
      fulfillmentMethod: value.fulfillmentMethod,
      deliveryAddress: value.deliveryAddress,
      customerNote: value.customerNote,
      paymentMethod: value.paymentMethod,
      honeypot: value.honeypot,
      items: value.items,
      normalizedPhone: whatsappPhoneE164,
      address: value.deliveryAddress,
      landmark: value.landmark,
      checkoutChannel: value.checkoutChannel,
    };
  });

/** A parsed checkout; chat orders created by the assistant may carry any order channel. */
export type CheckoutRequest = Omit<
  z.output<typeof checkoutRequestSchema>,
  "checkoutChannel"
> & { checkoutChannel: CheckoutChannel };

export type CheckoutItem = z.output<typeof checkoutItemSchema>;
