import { z } from "zod";

import { productIntakeService } from "@/features/admin/product-intake/server/intake-instance";
import {
  intakeActor,
  intakeFailure,
  json,
  underAiLimit,
  uuidParam,
} from "@/features/admin/product-intake/server/intake-http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/** Cuts the product out again from the stored original, with the middle of the photo. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ itemId: string }> },
) {
  const actor = await intakeActor(request, true);
  if (actor instanceof Response) return actor;
  try {
    const itemId = uuidParam.parse((await params).itemId);
    const { index } = z
      .object({ index: z.number().int().min(0).max(3) })
      .parse(await request.json());
    if (!(await underAiLimit(actor)))
      return json(
        { ok: false, message: "تم استخدام التحليل كثيراً. حاولي بعد قليل." },
        429,
      );
    const item = await productIntakeService.retryPhoto(actor, itemId, index);
    return json({ ok: true, item });
  } catch (error) {
    return intakeFailure(error);
  }
}
