import { assistantConversations } from "@/features/admin/application/admin-services";
import { jsonNoStore } from "@/features/admin/auth/admin-api-response";
import { authorizeAssistant } from "@/features/assistant/application/assistant-access";
import { errorCode, logEvent } from "@/server/log/ops-log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const access = await authorizeAssistant(request, { mutation: false });
  if (access instanceof Response) return access;
  const conversationId = await assistantConversations.latest(access.actor);
  const messages = conversationId
    ? await assistantConversations.messages(access.actor, conversationId)
    : [];
  return jsonNoStore({ ok: true, conversationId, mode: access.mode, messages });
}

// Ends the given conversation (with its open drafts and unconfirmed cards) and returns a fresh, empty one.
export async function DELETE(request: Request) {
  const access = await authorizeAssistant(request, { mutation: true });
  if (access instanceof Response) return access;
  const url = new URL(request.url);
  try {
    const conversationId = await assistantConversations.startFresh(
      access.actor,
      url.searchParams.get("id"),
    );
    return jsonNoStore({ ok: true, conversationId });
  } catch (error) {
    logEvent("error", "assistant.conversation.reset_failed", {
      code: errorCode(error),
    });
    return jsonNoStore(
      { ok: false, message: "تعذّر بدء محادثة جديدة. حاولي مرة ثانية." },
      500,
    );
  }
}
