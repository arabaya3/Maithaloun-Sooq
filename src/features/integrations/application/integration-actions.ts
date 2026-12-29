"use server";

import { randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { requireTrustedAdminMutation } from "@/features/admin/auth/admin-session";
import {
  liveSender,
  shopAssistantService,
} from "@/features/shop-assistant/application/shop-assistant-instance";
import type { MessageSender } from "@/features/shop-assistant/domain/transport";
import { SimulatorSender } from "@/features/shop-assistant/infrastructure/cloud-api";
import { errorCode, logEvent } from "@/server/log/ops-log";

import {
  connectorById,
  connectorIds,
  type ConnectorId,
} from "../domain/connectors";
import type { NormalizedInbound } from "../domain/inbound";
import { IntegrationError } from "./integration-service";
import {
  channelGateway,
  connectFlows,
  inboundPipeline,
  integrationService,
} from "./integrations-instance";

const PAGE = "/admin/integrations";
const INBOX = "/admin/messages";
const connectorSchema = z.enum(connectorIds);

async function requireOwner() {
  const actor = await requireTrustedAdminMutation();
  if (actor.role !== "owner") redirect("/admin");
  return actor;
}

function back(result: string, page = PAGE): never {
  revalidatePath(page);
  redirect(`${page}?result=${result}`);
}

/** Fake mode only: «اربط» makes a pretend account so the pipeline can be tried. */
export async function connectFakeAction(formData: FormData) {
  const actor = await requireOwner();
  const connector = connectorSchema.safeParse(formData.get("connector"));
  if (!connector.success) back("failed");
  try {
    await connectFlows.connectFake(actor, connector.data);
  } catch {
    back("failed");
  }
  back("connected");
}

export async function disconnectAction(formData: FormData) {
  const actor = await requireOwner();
  const connector = connectorSchema.safeParse(formData.get("connector"));
  if (!connector.success) back("failed");
  await integrationService.disconnect(actor, connector.data);
  back("disconnected");
}

export async function connectImapAction(formData: FormData) {
  const actor = await requireOwner();
  try {
    await connectFlows.connectImap(actor, {
      address: formData.get("address"),
      imapHost: formData.get("imapHost"),
      imapPort: formData.get("imapPort") || undefined,
      smtpHost: formData.get("smtpHost"),
      smtpPort: formData.get("smtpPort") || undefined,
      password: formData.get("password"),
    });
  } catch (error) {
    const code =
      error instanceof IntegrationError ? error.code : errorCode(error);
    logEvent("warn", "integrations.imap_connect_failed", { code });
    back(code === "IMAP_LOGIN_FAILED" ? "imap_login" : "failed");
  }
  back("connected");
}

const simulationSchema = z.object({
  connector: connectorSchema,
  text: z.string().trim().max(1000).default(""),
  sender: z.string().trim().max(120).optional(),
});

/**
 * Fake mode only: a message «arrives» on a fake connection and runs the real pipeline: the real
 * classifier, invoice extraction, assistant and order system. Orders from it are test orders.
 */
export async function simulateInboundAction(formData: FormData) {
  await requireOwner();
  if (!integrationService.fakeMode()) back("failed");
  const parsed = simulationSchema.safeParse({
    connector: formData.get("connector"),
    text: formData.get("text") ?? "",
    sender: formData.get("sender") || undefined,
  });
  if (!parsed.success) back("failed");
  const connection = await integrationService.active(parsed.data.connector);
  if (!connection?.row.isFake) back("not_connected");
  const connector = connectorById(parsed.data.connector)!;
  const file = formData.get("file");
  const inline: Record<string, string> = {};
  const attachments: NormalizedInbound["attachments"] = [];
  if (file instanceof File && file.size > 0) {
    // Server actions accept about 1 MB by default; the simulator stays within it.
    if (file.size > 900 * 1024) back("file_too_large");
    inline["fake-file-1"] = Buffer.from(await file.arrayBuffer()).toString(
      "base64",
    );
    attachments.push({
      ref: "fake-file-1",
      mimeType: file.type || "application/octet-stream",
      filename: file.name.slice(0, 200) || "file",
      sizeBytes: file.size,
    });
  }
  const senderKey =
    connector.channel === "whatsapp"
      ? "+970590000000"
      : connector.channel === "email"
        ? (parsed.data.sender?.toLowerCase() ?? "supplier@example.test")
        : (parsed.data.sender ?? "fake-customer-1");
  const id = await integrationService.record(
    {
      connectorId: parsed.data.connector,
      externalId: `fake-${randomUUID()}`,
      senderKey,
      senderLabel: "تجربة",
      subject:
        connector.channel === "email"
          ? parsed.data.text.split("\n")[0]?.slice(0, 120)
          : undefined,
      text: parsed.data.text,
      attachments,
      receivedAt: new Date(),
    },
    inline,
  );
  const result = id ? await inboundPipeline.process(id) : null;
  if (result?.conversationId) {
    revalidatePath(INBOX);
    redirect(`${INBOX}?c=${result.conversationId}`);
  }
  if (result?.extractionJobId) {
    redirect(`/admin/inventory/review/${result.extractionJobId}`);
  }
  back(
    result?.status === "done" || result?.status === "ignored"
      ? `simulated_${result.status}`
      : "failed",
  );
}

// ---------------------------------------------------------------------------------------------
// «الرسائل»: the owner's own replies and the bot switch, for every channel.
// ---------------------------------------------------------------------------------------------

const idSchema = z.string().uuid();
const replySchema = z.string().trim().min(1).max(1000);

function inboxBack(conversationId?: string, notice?: string): never {
  const params = new URLSearchParams();
  if (conversationId) params.set("c", conversationId);
  if (notice) params.set("notice", notice);
  revalidatePath(INBOX);
  redirect(params.size ? `${INBOX}?${params}` : INBOX);
}

const channelConnectors: Record<string, ConnectorId[]> = {
  whatsapp: ["whatsapp"],
  instagram: ["instagram"],
  messenger: ["messenger"],
  email: ["gmail", "email_imap"],
};

export async function setBotPausedAction(formData: FormData) {
  await requireOwner();
  const id = idSchema.safeParse(formData.get("conversationId"));
  if (!id.success) inboxBack();
  await shopAssistantService.setPaused(
    id.data,
    formData.get("paused") === "true",
  );
  inboxBack(id.data);
}

export async function inboxReplyAction(formData: FormData) {
  await requireOwner();
  const id = idSchema.safeParse(formData.get("conversationId"));
  const text = replySchema.safeParse(formData.get("text"));
  if (!id.success) inboxBack();
  if (!text.success) inboxBack(id.data, "empty");
  const conversation = await shopAssistantService.conversation(id.data);
  if (!conversation) inboxBack();
  let sender: MessageSender | null = conversation.isTest
    ? new SimulatorSender()
    : null;
  if (!sender) {
    for (const connectorId of channelConnectors[conversation.channel] ?? []) {
      const connection = await integrationService.active(connectorId);
      if (connection) {
        sender = channelGateway.sender(connectorId, connection);
        break;
      }
    }
  }
  // WhatsApp set up the older way (server settings) still works for replies.
  if (!sender && conversation.channel === "whatsapp") sender = liveSender();
  if (!sender) inboxBack(id.data, "not-connected");
  await shopAssistantService.ownerReply(id.data, text.data, sender);
  inboxBack(id.data);
}
