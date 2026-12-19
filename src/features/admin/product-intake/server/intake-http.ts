import "server-only";

import { createHash } from "node:crypto";

import { NextResponse } from "next/server";
import { z } from "zod";

import { authorizeAdminApi } from "@/features/admin/auth/authorize-admin-api";
import { PostgresRateLimiter } from "@/features/admin/auth/postgres-rate-limiter";
import {
  AuthorizationError,
  type AdminActor,
} from "@/features/admin/domain/admin-actor";
import { can } from "@/features/admin/domain/permissions";
import { db } from "@/server/db/db";
import { getServerEnv } from "@/server/env/env";

import { IntakeError } from "./intake-service";
import { MarketResearchError } from "./market-research";
import { PhotoInputError } from "./image-pipeline";

const noStore = { "Cache-Control": "no-store, max-age=0" };
const limiter = new PostgresRateLimiter(db);

export const uuidParam = z.uuid();

export function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStore });
}

/**
 * The same guard as every admin API (active session, and for changes the trusted origin), plus the
 * owner's permissions: this flow creates products and records costs and stock.
 */
export async function intakeActor(
  request: Request,
  mutation: boolean,
): Promise<AdminActor | NextResponse> {
  const actor = await authorizeAdminApi(request, mutation);
  if (!actor) return json({ ok: false, message: "سجّلي الدخول من جديد." }, 401);
  if (!can(actor, "settings.manage") || !can(actor, "stock.adjust"))
    return json({ ok: false, message: "إضافة المنتجات للمالك فقط." }, 403);
  return actor;
}

/** Photo reading, cut-outs and web searches cost money and CPU, so they are capped per owner. */
export async function underAiLimit(actor: AdminActor): Promise<boolean> {
  const keyHash = createHash("sha256")
    .update(`${actor.id}:${getServerEnv().ORDER_RATE_LIMIT_PEPPER}`)
    .digest("hex");
  const rate = await limiter.hit({
    scope: "admin_product_intake",
    keyHash,
    limit: 120,
    windowMs: 60 * 60 * 1_000,
  });
  return rate.allowed;
}

export function intakeFailure(error: unknown) {
  if (error instanceof AuthorizationError)
    return json({ ok: false, message: "إضافة المنتجات للمالك فقط." }, 403);
  if (error instanceof PhotoInputError)
    return json(
      {
        ok: false,
        message: "اختاري صورة JPG أو PNG أو WebP بحجم أقل من 12MB.",
      },
      400,
    );
  if (error instanceof MarketResearchError)
    return json(
      {
        ok: false,
        message:
          error.code === "not_configured"
            ? "البحث عن أسعار السوق غير مهيأ (يحتاج مفتاح Claude على الخادم)."
            : "تعذّر البحث عن أسعار السوق الآن. حاولي لاحقاً.",
      },
      error.code === "not_configured" ? 503 : 502,
    );
  if (error instanceof IntakeError) {
    const messages: Record<IntakeError["code"], [string, number]> = {
      not_found: ["العنصر غير موجود. حدّثي الصفحة.", 404],
      batch_full: [
        "وصلتِ للحد الأقصى من المنتجات في هذه الجلسة. انشري ثم ابدئي جلسة جديدة.",
        409,
      ],
      too_many_photos: ["أربع صور كحد أقصى للمنتج الواحد.", 400],
      no_photo: ["اختاري صورة واحدة على الأقل.", 400],
      published: ["هذا المنتج نُشر، عدّليه من صفحة المنتجات.", 409],
      invalid_input: ["تحقّقي من الحقول.", 400],
    };
    const [message, status] = messages[error.code];
    return json({ ok: false, message }, status);
  }
  if (error instanceof z.ZodError)
    return json({ ok: false, message: "تحقّقي من الحقول." }, 400);
  return json({ ok: false, message: "حدث خطأ. حاولي مرة أخرى." }, 500);
}
