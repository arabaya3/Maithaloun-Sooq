import { NextResponse } from "next/server";

import { authorizeAdminApi } from "@/features/admin/auth/authorize-admin-api";
import { integrationService } from "@/features/integrations/application/integrations-instance";
import { issueOAuthState } from "@/features/integrations/application/oauth-state";
import { loginDialogUrl } from "@/features/social/infrastructure/meta-oauth";
import { getServerEnv } from "@/server/env/env";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Starts Facebook Login for Business for Messenger or Instagram messages. */
export async function GET(request: Request) {
  const actor = await authorizeAdminApi(request);
  const connector = new URL(request.url).searchParams.get("connector");
  if (
    !actor ||
    actor.role !== "owner" ||
    (connector !== "messenger" && connector !== "instagram")
  ) {
    return new NextResponse(null, { status: 404 });
  }
  try {
    integrationService.assertReady(connector);
  } catch {
    return new NextResponse(null, { status: 404 });
  }
  const { APP_ORIGIN } = getServerEnv();
  const state = await issueOAuthState(connector);
  return NextResponse.redirect(
    loginDialogUrl(
      {
        appId: process.env.META_APP_ID ?? "",
        appSecret: "",
        redirectUri: `${APP_ORIGIN}/admin/api/integrations/meta/callback`,
        graphVersion: process.env.META_GRAPH_VERSION || undefined,
        loginConfigId: process.env.META_MESSAGING_CONFIG_ID || undefined,
      },
      state,
    ),
    { headers: { "Cache-Control": "no-store, max-age=0" } },
  );
}
