import { productIntakeService } from "@/features/admin/product-intake/server/intake-instance";
import {
  intakeActor,
  intakeFailure,
  json,
  underAiLimit,
  uuidParam,
} from "@/features/admin/product-intake/server/intake-http";
import { MAX_PHOTOS_PER_PRODUCT } from "@/features/admin/product-intake/server/intake-service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// Cutting out and reading up to four photos can take a while on the server's CPU.
export const maxDuration = 300;

/** One product: its photos are cleaned, read and checked for duplicates, and saved step by step. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ batchId: string }> },
) {
  const actor = await intakeActor(request, true);
  if (actor instanceof Response) return actor;
  try {
    const batchId = uuidParam.parse((await params).batchId);
    if (!(await underAiLimit(actor)))
      return json(
        { ok: false, message: "تم استخدام التحليل كثيراً. حاولي بعد قليل." },
        429,
      );
    const form = await request.formData();
    const files = form
      .getAll("photo")
      .filter((value): value is File => value instanceof File);
    if (files.length > MAX_PHOTOS_PER_PRODUCT)
      return json(
        { ok: false, message: "أربع صور كحد أقصى للمنتج الواحد." },
        400,
      );
    const photos = await Promise.all(
      files.map(async (file) => Buffer.from(await file.arrayBuffer())),
    );
    const item = await productIntakeService.addItem(actor, batchId, photos);
    return json({ ok: true, item });
  } catch (error) {
    return intakeFailure(error);
  }
}
