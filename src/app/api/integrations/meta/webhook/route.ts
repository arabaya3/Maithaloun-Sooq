import { after, NextResponse } from "next/server";

import { PostgresRateLimiter } from "@/features/admin/auth/postgres-rate-limiter";
import {
  inboundPipeline,
  integrationService,
} from "@/features/integrations/application/integrations-instance";
import { recordMetaWebhook } from "@/features/integrations/application/meta-webhook";
import {
  validMetaSignature,
  verifyChallenge,
} from "@/features/integrations/domain/webhook-signature";
import { db } from "@/server/db/db";
import { errorCode, logEvent } from "@/server/log/ops-log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_WEBHOOK_BYTES = 512_000;
const limiter = new PostgresRateLimiter(db);

/** Meta's subscription check for WhatsApp, Messenger and Instagram (one callback URL). */
export function GET(request: Request) {
  const challenge = verifyChallenge(
    new URL(request.url).searchParams,
    process.env.INTEGRATIONS_VERIFY_TOKEN?.trim(),
  );
  if (challenge === null) return new NextResponse(null, { status: 403 });
  return new NextResponse(challenge, {
    headers: { "content-type": "text/plain" },
  });
}

/**
 * Message webhooks. The body must be signed with the app secret; it is stored at once (the
 * provider's message id makes redeliveries no-ops), answered with 200, and processed after.
 */
export async function POST(request: Request) {
  const appSecret = process.env.META_APP_SECRET?.trim();
  if (!appSecret) return new NextResponse(null, { status: 404 });
  const raw = await request.text();
  if (raw.length > MAX_WEBHOOK_BYTES) {
    return new NextResponse(null, { status: 413 });
  }
  if (
    !validMetaSignature(
      raw,
      request.headers.get("x-hub-signature-256"),
      appSecret,
    )
  ) {
    return new NextResponse(null, { status: 401 });
  }
  const { allowed } = await limiter.hit({
    scope: "integrations:meta-webhook",
    keyHash: "all",
    limit: 1200,
    windowMs: 60_000,
  });
  if (!allowed) return new NextResponse(null, { status: 429 });

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return new NextResponse(null, { status: 400 });
  }
  const ids = await recordMetaWebhook(integrationService, body);
  if (ids.length) {
    after(async () => {
      for (const id of ids) {
        try {
          await inboundPipeline.process(id);
        } catch (error) {
          logEvent("error", "integrations.webhook_process_failed", {
            code: errorCode(error),
          });
        }
      }
    });
  }
  return NextResponse.json({ ok: true, received: ids.length });
}
