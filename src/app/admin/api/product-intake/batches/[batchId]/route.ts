import { productIntakeService } from "@/features/admin/product-intake/server/intake-instance";
import {
  intakeActor,
  intakeFailure,
  json,
  uuidParam,
} from "@/features/admin/product-intake/server/intake-http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ batchId: string }> },
) {
  const actor = await intakeActor(request, false);
  if (actor instanceof Response) return actor;
  try {
    const batchId = uuidParam.parse((await params).batchId);
    return json({
      ok: true,
      batch: await productIntakeService.getBatch(actor, batchId),
    });
  } catch (error) {
    return intakeFailure(error);
  }
}
