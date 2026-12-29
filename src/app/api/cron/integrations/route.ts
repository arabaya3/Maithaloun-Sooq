import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import {
  channelGateway,
  inboundPipeline,
  integrationService,
} from "@/features/integrations/application/integrations-instance";
import { connectors } from "@/features/integrations/domain/connectors";
import { errorCode, logEvent } from "@/server/log/ops-log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

const headers = { "Cache-Control": "no-store, max-age=0" };

function isAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 32) return false;
  const provided = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return (
    provided.length === expected.length && timingSafeEqual(provided, expected)
  );
}

/** Every few minutes: poll connected mailboxes, then retry messages a webhook left unfinished. */
export async function GET(request: Request) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ ok: false }, { status: 401, headers });
  }
  const polled: Record<string, number> = {};
  const ids: string[] = [];
  for (const connector of connectors.filter((item) => item.intake === "poll")) {
    const connection = await integrationService.active(connector.id);
    if (!connection) continue;
    try {
      const messages = await channelGateway.poll(connector.id, connection);
      polled[connector.id] = messages.length;
      for (const message of messages) {
        const id = await integrationService.record(message);
        if (id) ids.push(id);
      }
    } catch (error) {
      const code = errorCode(error);
      await integrationService.markError(connector.id, code);
      logEvent("warn", "integrations.poll_failed", {
        connector: connector.id,
        code,
      });
    }
  }
  ids.push(...(await integrationService.pending()));
  const results: Record<string, number> = {};
  for (const id of new Set(ids)) {
    const result = await inboundPipeline.process(id);
    results[result.status] = (results[result.status] ?? 0) + 1;
  }
  return NextResponse.json({ ok: true, polled, results }, { headers });
}
