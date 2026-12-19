import { productIntakeService } from "@/features/admin/product-intake/server/intake-instance";
import {
  intakeActor,
  intakeFailure,
  json,
} from "@/features/admin/product-intake/server/intake-http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The newest unfinished batch, so the owner can continue where she stopped. */
export async function GET(request: Request) {
  const actor = await intakeActor(request, false);
  if (actor instanceof Response) return actor;
  try {
    const batchId = await productIntakeService.latestOpenBatch(actor);
    if (!batchId) return json({ ok: true, batch: null });
    return json({
      ok: true,
      batch: await productIntakeService.getBatch(actor, batchId),
    });
  } catch (error) {
    return intakeFailure(error);
  }
}

export async function POST(request: Request) {
  const actor = await intakeActor(request, true);
  if (actor instanceof Response) return actor;
  try {
    const batchId = await productIntakeService.createBatch(actor);
    return json({
      ok: true,
      batch: await productIntakeService.getBatch(actor, batchId),
    });
  } catch (error) {
    return intakeFailure(error);
  }
}
