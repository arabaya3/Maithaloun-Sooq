import { NextResponse } from "next/server";

import { authorizeAdminApi } from "@/features/admin/auth/authorize-admin-api";
import { connectFlows } from "@/features/integrations/application/integrations-instance";
import { IntegrationError } from "@/features/integrations/application/integration-service";
import { errorCode, logEvent } from "@/server/log/ops-log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const headers = { "Cache-Control": "no-store, max-age=0" };

/** The browser finished Meta's Embedded Signup and sends the one-time code with the ids it chose. */
export async function POST(request: Request) {
  const actor = await authorizeAdminApi(request, true);
  if (!actor || actor.role !== "owner") {
    return NextResponse.json({ ok: false }, { status: 403, headers });
  }
  const body: unknown = await request.json().catch(() => null);
  try {
    const label = await connectFlows.connectWhatsApp(actor, body);
    return NextResponse.json({ ok: true, label }, { headers });
  } catch (error) {
    const code =
      error instanceof IntegrationError ? error.code : errorCode(error);
    logEvent("warn", "integrations.whatsapp_connect_failed", { code });
    return NextResponse.json({ ok: false, code }, { status: 400, headers });
  }
}
