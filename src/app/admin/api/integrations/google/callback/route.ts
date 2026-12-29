import { NextResponse } from "next/server";

import { authorizeAdminApi } from "@/features/admin/auth/authorize-admin-api";
import { connectFlows } from "@/features/integrations/application/integrations-instance";
import { consumeOAuthState } from "@/features/integrations/application/oauth-state";
import { getServerEnv } from "@/server/env/env";
import { errorCode, logEvent } from "@/server/log/ops-log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const { APP_ORIGIN } = getServerEnv();
  const back = (result: string) =>
    NextResponse.redirect(`${APP_ORIGIN}/admin/integrations?result=${result}`, {
      headers: { "Cache-Control": "no-store, max-age=0" },
    });
  const actor = await authorizeAdminApi(request);
  if (!actor || actor.role !== "owner")
    return new NextResponse(null, { status: 404 });
  const params = new URL(request.url).searchParams;
  if ((await consumeOAuthState(params.get("state"))) !== "gmail")
    return back("state");
  const code = params.get("code");
  if (!code) return back("cancelled");
  try {
    await connectFlows.connectGmail(actor, code);
    return back("connected");
  } catch (error) {
    logEvent("warn", "integrations.gmail_connect_failed", {
      code: errorCode(error),
    });
    return back("failed");
  }
}
