import "server-only";

import { createHash } from "node:crypto";

import { and, eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

import type { AdminActor } from "@/features/admin/domain/admin-actor";
import { normalizePalestinianPhone } from "@/features/orders/domain/phone";
import type { HandleResult } from "@/features/shop-assistant/application/shop-assistant-service";
import type {
  InboundMessage,
  MessageSender,
} from "@/features/shop-assistant/domain/transport";
import * as schema from "@/server/db/schema";
import { errorCode, logEvent } from "@/server/log/ops-log";

import {
  classifyByRules,
  type Classification,
  type MessageKind,
} from "../domain/classification";
import { connectorById, type ConnectorId } from "../domain/connectors";
import {
  invoiceLikeAttachments,
  type AttachmentRef,
  type NormalizedInbound,
} from "../domain/inbound";
import type { ChannelGateway } from "./channel-gateway";
import type {
  ActiveConnection,
  EventRow,
  IntegrationService,
} from "./integration-service";

type Database = PostgresJsDatabase<typeof schema>;

/** What the pipeline needs from the rest of the app; injected so tests can drive it end to end. */
export interface PipelineDependencies {
  database: Database;
  integrations: IntegrationService;
  gateway: ChannelGateway;
  classify: (
    message: Pick<NormalizedInbound, "text" | "subject" | "attachments">,
  ) => Promise<MessageKind>;
  createInvoiceJob: (
    actor: AdminActor,
    input: { files: { bytes: Buffer; name: string }[]; idempotencyKey: string },
  ) => Promise<{ jobId: string }>;
  handleCustomer: (
    inbound: InboundMessage,
    sender: MessageSender,
    options: { autoReply: boolean },
  ) => Promise<HandleResult>;
  notify: (input: {
    type: string;
    title: string;
    body: string;
    href: string;
    dedupeKey: string;
  }) => Promise<unknown>;
  pushOrder: (publicReference: string) => Promise<void>;
  /** Whether the assistant may answer customers on this connection automatically. */
  autoReplyAllowed: (
    connectorId: ConnectorId,
    connection: ActiveConnection,
    senderKey: string,
  ) => boolean;
}

export interface PipelineResult {
  status: "done" | "failed" | "ignored" | "skipped";
  kind?: MessageKind;
  extractionJobId?: string;
  conversationId?: string;
  handled?: HandleResult["handled"];
}

const MAX_INVOICE_FILES = 6;
const channelLabels: Record<ConnectorId, string> = {
  whatsapp: "واتساب",
  instagram: "إنستغرام",
  messenger: "ماسنجر",
  gmail: "Gmail",
  email_imap: "البريد",
};

/** An RFC 4122 shaped UUID from a stable seed, for idempotency keys. */
export function seededUuid(seed: string): string {
  const hex = createHash("sha256").update(seed).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Every inbound message, whatever the channel, goes through here:
 * classify (rules first, then a cheap model call) → a supplier invoice becomes a purchase draft
 * for the owner to review (stock changes only after «موافق»), a customer message goes to the
 * sales assistant, and the owner is told about both.
 */
export class InboundPipeline {
  constructor(private readonly deps: PipelineDependencies) {}

  async process(eventId: string): Promise<PipelineResult> {
    const event = await this.deps.integrations.claim(eventId);
    if (!event) return { status: "skipped" };
    const connectorId = event.connectorId as ConnectorId;
    const connector = connectorById(connectorId);
    try {
      const connection = await this.deps.integrations.active(connectorId);
      if (!connector || !connection) {
        await this.deps.integrations.finish(event.id, {
          status: "ignored",
          error: "NOT_CONNECTED",
        });
        return { status: "ignored" };
      }
      const message = toMessage(event);
      const classification = await this.classify(connectorId, message);

      if (
        classification.kind === "invoice" &&
        connector.capabilities.includes("supplier_invoices")
      ) {
        const files = invoiceLikeAttachments(message.attachments);
        if (files.length)
          return await this.invoice(
            event,
            connection,
            message,
            files,
            classification,
          );
      }

      // Newsletters and mail with no request never reach the assistant.
      if (connector.channel === "email" && classification.kind === "other") {
        await this.deps.integrations.finish(event.id, {
          status: "ignored",
          kind: classification.kind,
          kindSource: classification.source,
        });
        return { status: "ignored", kind: classification.kind };
      }
      return await this.customer(event, connection, message, classification);
    } catch (error) {
      const code = errorCode(error);
      logEvent("warn", "integrations.event_failed", {
        connector: connectorId,
        code,
      });
      await this.deps.integrations.finish(event.id, {
        status: "failed",
        error: code,
      });
      return { status: "failed" };
    }
  }

  private async classify(
    connectorId: ConnectorId,
    message: NormalizedInbound,
  ): Promise<Classification> {
    const knownSupplier =
      (await this.deps.integrations.sentInvoiceBefore(
        connectorId,
        message.senderKey,
      )) ||
      (connectorId === "whatsapp" &&
        (await this.isSupplierPhone(message.senderKey)));
    const byRule = classifyByRules(message, { knownSupplier });
    if (byRule) return byRule;
    return { kind: await this.deps.classify(message), source: "ai" };
  }

  private async isSupplierPhone(e164: string): Promise<boolean> {
    const suppliers = await this.deps.database
      .select({ phone: schema.suppliers.phone })
      .from(schema.suppliers)
      .where(eq(schema.suppliers.active, true));
    return suppliers.some(
      (supplier) =>
        supplier.phone && normalizePalestinianPhone(supplier.phone) === e164,
    );
  }

  private async ownerActor(): Promise<AdminActor> {
    const [owner] = await this.deps.database
      .select({
        id: schema.adminUsers.id,
        username: schema.adminUsers.username,
        displayName: schema.adminUsers.displayName,
        role: schema.adminUsers.role,
        active: schema.adminUsers.active,
      })
      .from(schema.adminUsers)
      .where(
        and(
          eq(schema.adminUsers.role, "owner"),
          eq(schema.adminUsers.active, true),
        ),
      )
      .limit(1);
    if (!owner) throw new Error("NO_OWNER");
    return owner;
  }

  private async invoice(
    event: EventRow,
    connection: ActiveConnection,
    message: NormalizedInbound,
    files: AttachmentRef[],
    classification: Classification,
  ): Promise<PipelineResult> {
    const connectorId = event.connectorId as ConnectorId;
    const downloaded: { bytes: Buffer; name: string }[] = [];
    for (const file of files.slice(0, MAX_INVOICE_FILES)) {
      downloaded.push({
        bytes: await this.deps.gateway.attachment(
          connectorId,
          connection,
          event,
          file,
        ),
        name: file.filename,
      });
    }
    const who = message.senderLabel || message.senderKey;
    const href = (jobId: string) => `/admin/inventory/review/${jobId}`;
    let jobId: string | null = null;
    let failure: string | null = null;
    try {
      // The files are stored first and read by the existing invoice extraction; it creates a draft
      // that waits for the owner. Nothing touches stock until the owner confirms it.
      ({ jobId } = await this.deps.createInvoiceJob(await this.ownerActor(), {
        files: downloaded,
        idempotencyKey: seededUuid(`integration-invoice:${event.id}`),
      }));
    } catch (error) {
      failure = errorCode(error);
      const detail = (error as { detail?: unknown }).detail;
      logEvent("warn", "integrations.invoice_extraction_failed", {
        connector: connectorId,
        code: failure,
        ...(typeof detail === "string" ? { detail } : {}),
      });
    }
    await this.deps.notify({
      type: "supplier_invoice",
      title: jobId ? "فاتورة مورد وصلت للمراجعة" : "فاتورة مورد وصلت ولم تُقرأ",
      body: jobId
        ? `من ${who} عبر ${channelLabels[connectorId]}. راجعيها واضغطي «موافق» ليدخل المخزون.`
        : `من ${who} عبر ${channelLabels[connectorId]}. افتحي تصوير الفاتورة وارفعيها يدوياً.`,
      href: jobId ? href(jobId) : "/admin/inventory/capture",
      dedupeKey: `integration-invoice:${event.id}`,
    });
    // A reading that failed is not retried: the files are on record and the owner was told.
    await this.deps.integrations.finish(event.id, {
      status: "done",
      kind: "invoice",
      kindSource: classification.source,
      extractionJobId: jobId,
      error: failure,
    });
    return {
      status: jobId ? "done" : "failed",
      kind: "invoice",
      extractionJobId: jobId ?? undefined,
    };
  }

  private async customer(
    event: EventRow,
    connection: ActiveConnection,
    message: NormalizedInbound,
    classification: Classification,
  ): Promise<PipelineResult> {
    const connectorId = event.connectorId as ConnectorId;
    const connector = connectorById(connectorId)!;
    const sender = this.deps.gateway.sender(connectorId, connection);
    const autoReply = this.deps.autoReplyAllowed(
      connectorId,
      connection,
      message.senderKey,
    );
    const email = connector.channel === "email";
    const text = [email && message.subject ? message.subject : "", message.text]
      .filter(Boolean)
      .join("\n");
    const result = await this.deps.handleCustomer(
      {
        provider: connection.row.isFake ? "simulator" : connectorId,
        providerMessageId: message.externalId,
        fromE164: connector.channel === "whatsapp" ? message.senderKey : "",
        channel: connector.channel,
        senderId:
          connector.channel === "whatsapp" ? undefined : message.senderKey,
        senderLabel: message.senderLabel,
        text: text || "(صورة أو ملف بدون نص)",
        receivedAt: message.receivedAt,
      },
      sender,
      { autoReply },
    );

    let orderId: string | null = null;
    if (result.handled === "order") {
      const [row] = await this.deps.database
        .select({
          id: schema.orders.id,
          publicReference: schema.orders.publicReference,
        })
        .from(schema.shopConversations)
        .innerJoin(
          schema.orders,
          eq(schema.orders.id, schema.shopConversations.lastOrderId),
        )
        .where(eq(schema.shopConversations.id, result.conversationId))
        .limit(1);
      if (row) {
        orderId = row.id;
        // The order service already wrote the inbox item; this sends the push.
        await this.deps.pushOrder(row.publicReference);
      }
    } else if (
      result.handled === "human" ||
      (!autoReply && result.handled === "paused")
    ) {
      await this.deps.notify({
        type: "customer_message",
        title:
          result.handled === "human"
            ? `زبون يطلب الرد منك عبر ${channelLabels[connectorId]}`
            : `رسالة جديدة عبر ${channelLabels[connectorId]}`,
        body: `${message.senderLabel || "زبون"}: افتحي الرسائل للرد.`,
        href: `/admin/messages?c=${result.conversationId}`,
        dedupeKey: `integration-message:${event.id}`,
      });
    }
    await this.deps.integrations.finish(event.id, {
      status: "done",
      kind: classification.kind,
      kindSource: classification.source,
      conversationId: result.conversationId,
      orderId,
      keepPayload: email
        ? {
            subject: message.subject ?? null,
            replyRef: message.replyRef ?? null,
          }
        : {},
    });
    return {
      status: "done",
      kind: classification.kind,
      conversationId: result.conversationId,
      handled: result.handled,
    };
  }
}

function toMessage(event: EventRow): NormalizedInbound {
  const payload = event.payload as {
    text?: string;
    subject?: string | null;
    senderLabel?: string | null;
    attachments?: AttachmentRef[];
    replyRef?: NormalizedInbound["replyRef"] | null;
  };
  return {
    connectorId: event.connectorId as ConnectorId,
    externalId: event.externalId,
    senderKey: event.senderKey,
    senderLabel: payload.senderLabel ?? undefined,
    subject: payload.subject ?? undefined,
    text: payload.text ?? "",
    attachments: Array.isArray(payload.attachments) ? payload.attachments : [],
    receivedAt: event.receivedAt,
    replyRef: payload.replyRef ?? undefined,
  };
}
