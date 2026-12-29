import { NextResponse } from "next/server";

import { authorizeAdminApi } from "@/features/admin/auth/authorize-admin-api";
import { googleAppFromEnv } from "@/features/integrations/application/channel-gateway";
import { integrationService } from "@/features/integrations/application/integrations-instance";
import { issueOAuthState } from "@/features/integrations/application/oauth-state";
import { googleAuthUrl } from "@/features/integrations/infrastructure/gmail";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Starts Google sign-in for Gmail (read-only plus send). */
export async function GET(request: Request) {
  const actor = await authorizeAdminApi(request);
  const app = googleAppFromEnv();
  if (!actor || actor.role !== "owner" || !app) {
    return new NextResponse(null, { status: 404 });
  }
  try {
    integrationService.assertReady("gmail");
  } catch {
    return new NextResponse(null, { status: 404 });
  }
  const state = await issueOAuthState("gmail");
  return NextResponse.redirect(googleAuthUrl(app, state), {
    headers: { "Cache-Control": "no-store, max-age=0" },
  });
}
