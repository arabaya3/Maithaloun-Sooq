import { z } from "zod";

import { productIntakeService } from "@/features/admin/product-intake/server/intake-instance";
import {
  intakeActor,
  intakeFailure,
  json,
  uuidParam,
} from "@/features/admin/product-intake/server/intake-http";
import { parseIlsToAgorot } from "@/shared/lib/parse-ils";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const text = (limit: number) => z.string().max(limit).optional();
const patchSchema = z
  .object({
    values: z
      .object({
        nameAr: text(160),
        nameEn: text(120),
        brand: text(80),
        size: text(80),
        color: text(40),
        scent: text(60),
        categoryId: text(40),
        description: text(600),
        barcode: z
          .string()
          .regex(/^\d{0,14}$/)
          .optional(),
        packCount: z
          .string()
          .regex(/^\d{0,3}$/)
          .optional(),
        duplicatesAcknowledged: z.boolean().optional(),
      })
      .strict()
      .optional(),
    costIls: z.string().max(20).optional(),
    sellPriceIls: z.string().max(20).optional(),
    stockQuantity: z
      .string()
      .regex(/^\d{0,6}$/)
      .optional(),
    photoUse: z
      .array(z.enum(["processed", "original"]))
      .max(4)
      .optional(),
  })
  .strict();

class MoneyError extends Error {}

/** Empty clears the amount; anything else must be a positive shekel amount. */
function money(value: string | undefined): number | null | undefined {
  if (value === undefined) return undefined;
  if (!value.trim()) return null;
  const agorot = parseIlsToAgorot(value.trim());
  if (agorot === null || agorot <= 0) throw new MoneyError();
  return agorot;
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ itemId: string }> },
) {
  const actor = await intakeActor(request, true);
  if (actor instanceof Response) return actor;
  try {
    const itemId = uuidParam.parse((await params).itemId);
    const body = patchSchema.parse(await request.json());
    let costAgorot: number | null | undefined;
    let sellPriceAgorot: number | null | undefined;
    try {
      costAgorot = money(body.costIls);
      sellPriceAgorot = money(body.sellPriceIls);
    } catch {
      return json(
        { ok: false, message: "اكتب المبلغ بالشيكل، مثل 12 أو 12.50." },
        400,
      );
    }
    const item = await productIntakeService.updateItem(actor, itemId, {
      values: body.values,
      costAgorot,
      sellPriceAgorot,
      stockQuantity:
        body.stockQuantity === undefined
          ? undefined
          : body.stockQuantity === ""
            ? null
            : Number(body.stockQuantity),
      photoUse: body.photoUse,
    });
    return json({ ok: true, item });
  } catch (error) {
    return intakeFailure(error);
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ itemId: string }> },
) {
  const actor = await intakeActor(request, true);
  if (actor instanceof Response) return actor;
  try {
    const itemId = uuidParam.parse((await params).itemId);
    await productIntakeService.removeItem(actor, itemId);
    return json({ ok: true });
  } catch (error) {
    return intakeFailure(error);
  }
}
