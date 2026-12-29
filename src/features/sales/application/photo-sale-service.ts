import "server-only";

import type { AdminActor } from "@/features/admin/domain/admin-actor";
import { assertPermission } from "@/features/admin/domain/permissions";
import type { StockListItem } from "@/features/inventory/application/inventory-service";
import {
  InvoiceFileError,
  prepareInvoiceFile,
} from "@/features/purchasing/infrastructure/invoice-files";
import {
  MAX_SALE_PHOTOS,
  buildPhotoSaleLines,
  catalogPromptList,
  photoSaleRecognitionSchema,
  type PhotoSaleCatalogVariant,
  type PhotoSaleLine,
} from "@/features/sales/domain/photo-sale";
import { AiError } from "@/server/ai/openai-client";
import type { SalePhotoRecognizer } from "@/server/ai/sale-photo-recognizer";

export type PhotoSaleErrorCode =
  | "no_photos"
  | "too_many_photos"
  | "unsupported_photo"
  | "photo_too_large"
  | "ai_failed";

export class PhotoSaleError extends Error {
  constructor(readonly code: PhotoSaleErrorCode) {
    super(code);
    this.name = "PhotoSaleError";
  }
}

export interface PhotoSaleAnalysis {
  lines: PhotoSaleLine[];
  warnings: string[];
}

export class PhotoSaleService {
  constructor(
    private readonly dependencies: {
      listStock: (actor: AdminActor) => Promise<StockListItem[]>;
      recognizer: () => SalePhotoRecognizer;
    },
  ) {}

  // Read-only: recognises the products and returns a draft. Nothing is written here;
  // the sale is posted later through SalesService after the owner reviews it.
  async analyze(
    actor: AdminActor,
    photos: ReadonlyArray<{ bytes: Buffer; name: string }>,
  ): Promise<PhotoSaleAnalysis> {
    assertPermission(actor, "sales.record");
    if (!photos.length) throw new PhotoSaleError("no_photos");
    if (photos.length > MAX_SALE_PHOTOS) {
      throw new PhotoSaleError("too_many_photos");
    }
    const prepared = await Promise.all(
      photos.map(async (photo) => {
        try {
          const file = await prepareInvoiceFile(photo.bytes, photo.name);
          if (file.kind !== "invoice_image") {
            throw new PhotoSaleError("unsupported_photo");
          }
          return file.bytes;
        } catch (error) {
          if (error instanceof InvoiceFileError) {
            throw new PhotoSaleError(
              error.code === "file_too_large"
                ? "photo_too_large"
                : "unsupported_photo",
            );
          }
          throw error;
        }
      }),
    );

    const stock = await this.dependencies.listStock(actor);
    const catalog: PhotoSaleCatalogVariant[] = stock.map((item) => ({
      variantId: item.variantId,
      productName: item.name,
      variantLabel: item.variantLabel,
      sku: item.sku,
      barcode: item.barcode,
      priceAgorot: item.salePriceAgorot,
    }));

    let raw: unknown;
    try {
      raw = await this.dependencies.recognizer().recognize({
        photos: prepared,
        catalogList: catalogPromptList(catalog),
      });
    } catch (error) {
      if (error instanceof AiError) throw new PhotoSaleError("ai_failed");
      throw error;
    }
    const parsed = photoSaleRecognitionSchema.safeParse(raw);
    if (!parsed.success) throw new PhotoSaleError("ai_failed");
    return {
      lines: buildPhotoSaleLines(parsed.data, catalog),
      warnings: parsed.data.warnings,
    };
  }
}

export function photoSaleErrorMessage(error: unknown): string {
  if (error instanceof PhotoSaleError) {
    switch (error.code) {
      case "no_photos":
        return "صوّري المنتجات أولاً.";
      case "too_many_photos":
        return `يمكن إرسال ${MAX_SALE_PHOTOS} صور كحد أقصى.`;
      case "photo_too_large":
        return "الصورة كبيرة جداً. جرّبي صورة أصغر.";
      case "unsupported_photo":
        return "هذا الملف ليس صورة صالحة. استخدمي JPG أو PNG.";
      case "ai_failed":
        return "تعذّرت قراءة الصور الآن. جرّبي مرة ثانية أو أدخلي البيع يدوياً.";
    }
  }
  return "حدث خطأ غير متوقع. جرّبي مرة ثانية.";
}
