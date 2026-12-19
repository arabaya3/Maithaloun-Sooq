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

/** Market prices by web search: Jenin and the West Bank first, wider only when evidence is thin. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ itemId: string }> },
) {
  const actor = await intakeActor(request, true);
  if (actor instanceof Response) return actor;
  try {
    const itemId = uuidParam.parse((await params).itemId);
    if (!(await underAiLimit(actor)))
      return json(
        { ok: false, message: "تم استخدام البحث كثيراً. حاولي بعد قليل." },
        429,
      );
    const item = await productIntakeService.research(actor, itemId);
    return json({ ok: true, item });
  } catch (error) {
    return intakeFailure(error);
  }
}
