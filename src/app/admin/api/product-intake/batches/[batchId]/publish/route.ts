import { revalidatePath } from "next/cache";
import { z } from "zod";

import { revalidateStorefront } from "@/features/catalog/application/revalidate-storefront";
import { productIntakeService } from "@/features/admin/product-intake/server/intake-instance";
import {
  intakeActor,
  intakeFailure,
  json,
  uuidParam,
} from "@/features/admin/product-intake/server/intake-http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Publishes the batch after the owner's explicit confirmation; safe to retry. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ batchId: string }> },
) {
  const actor = await intakeActor(request, true);
  if (actor instanceof Response) return actor;
  try {
    const batchId = uuidParam.parse((await params).batchId);
    const body = z
      .object({ confirm: z.literal(true) })
      .safeParse(await request.json().catch(() => null));
    if (!body.success)
      return json({ ok: false, message: "أكّدي النشر أولاً." }, 400);
    const results = await productIntakeService.publishBatch(actor, batchId);
    if (results.some((result) => result.outcome.ok)) {
      // The same refresh every product change uses: both storefront languages and the admin lists.
      revalidateStorefront();
      revalidatePath("/", "layout");
      revalidatePath("/admin/products");
    }
    return json({
      ok: true,
      results,
      batch: await productIntakeService.getBatch(actor, batchId),
    });
  } catch (error) {
    return intakeFailure(error);
  }
}
