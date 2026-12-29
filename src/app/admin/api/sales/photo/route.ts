import { photoSaleService } from "@/features/admin/application/admin-services";
import {
  jsonNoStore,
  unauthorizedJson,
} from "@/features/admin/auth/admin-api-response";
import { allowAdminRequest } from "@/features/admin/auth/admin-rate-limit";
import { authorizeAdminApi } from "@/features/admin/auth/authorize-admin-api";
import { AuthorizationError } from "@/features/admin/domain/admin-actor";
import {
  PhotoSaleError,
  photoSaleErrorMessage,
} from "@/features/sales/application/photo-sale-service";
import { MAX_INVOICE_UPLOAD_BYTES } from "@/features/purchasing/domain/invoice-upload";
import { errorCode, logEvent } from "@/server/log/ops-log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

const BODY_LIMIT = MAX_INVOICE_UPLOAD_BYTES + 500_000;

// Reads photos of what a walk-in customer is buying and returns a draft sale. It writes nothing.
export async function POST(request: Request) {
  const requestId = crypto.randomUUID();
  const actor = await authorizeAdminApi(request, true);
  if (!actor) return unauthorizedJson();
  if (!(await allowAdminRequest(actor, "admin_photo_sale_ai", 60))) {
    return jsonNoStore(
      {
        ok: false,
        message: "عدد الصور المقروءة كبير خلال ساعة. حاولي بعد قليل.",
      },
      429,
    );
  }
  if (Number(request.headers.get("content-length") ?? 0) > BODY_LIMIT) {
    return jsonNoStore(
      { ok: false, message: "حجم الصور كبير. احذفي صورة وحاولي مجدداً." },
      413,
    );
  }
  try {
    const formData = await request.formData();
    const photos = await Promise.all(
      formData
        .getAll("photos")
        .filter((entry): entry is File => entry instanceof File)
        .map(async (file) => ({
          bytes: Buffer.from(await file.arrayBuffer()),
          name: file.name,
        })),
    );
    const analysis = await photoSaleService.analyze(actor, photos);
    logEvent("info", "photo_sale.analysed", {
      requestId,
      photos: photos.length,
      lines: analysis.lines.length,
      unmatched: analysis.lines.filter((line) => line.status === "unmatched")
        .length,
    });
    return jsonNoStore({ ok: true, ...analysis });
  } catch (error) {
    const status =
      error instanceof AuthorizationError
        ? 403
        : error instanceof PhotoSaleError
          ? error.code === "ai_failed"
            ? 502
            : 400
          : 500;
    logEvent(status >= 500 ? "error" : "warn", "photo_sale.failed", {
      requestId,
      code: errorCode(error),
      status,
    });
    return jsonNoStore(
      { ok: false, message: photoSaleErrorMessage(error) },
      status,
    );
  }
}
