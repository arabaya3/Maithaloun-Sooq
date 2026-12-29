import { NextResponse } from "next/server";

import { authorizeAdminApi } from "@/features/admin/auth/authorize-admin-api";
import { connectFlows } from "@/features/integrations/application/integrations-instance";
import { IntegrationError } from "@/features/integrations/application/integration-service";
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
  const connector = await consumeOAuthState(params.get("state"));
  if (connector !== "messenger" && connector !== "instagram")
    return back("state");
  const code = params.get("code");
  if (!code) return back("cancelled");
  try {
    await connectFlows.connectMetaPage(
      actor,
      connector,
      code,
      `${APP_ORIGIN}/admin/api/integrations/meta/callback`,
    );
    return back("connected");
  } catch (error) {
    const code =
      error instanceof IntegrationError ? error.code : errorCode(error);
    logEvent("warn", "integrations.meta_connect_failed", { connector, code });
    return back(
      code === "META_NO_INSTAGRAM_ACCOUNT"
        ? "no_instagram"
        : code === "META_NO_SINGLE_PAGE"
          ? "no_page"
          : "failed",
    );
  }
}
