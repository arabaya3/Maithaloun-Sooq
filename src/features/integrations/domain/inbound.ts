import { z } from "zod";

import type { ConnectorId } from "./connectors";

/** A file the message carries. The bytes are fetched later, by the connector, from `ref`. */
export interface AttachmentRef {
  /** WhatsApp media id, Messenger/IG CDN url, Gmail attachment id, or IMAP body part. */
  ref: string;
  mimeType: string;
  filename: string;
  sizeBytes?: number;
}

/** One inbound message from any channel, after parsing. */
export interface NormalizedInbound {
  connectorId: ConnectorId;
  externalId: string;
  /** WhatsApp E.164, Messenger/IG sender id, or a lower-cased email address. */
  senderKey: string;
  senderLabel?: string;
  /** Email subject, kept for classification and the reply's "Re:". */
  subject?: string;
  text: string;
  attachments: AttachmentRef[];
  receivedAt: Date;
  /** Email threading: the Message-ID to answer and the Gmail thread. */
  replyRef?: { messageId?: string; threadId?: string };
}

export const MAX_TEXT_CHARS = 4000;
const INVOICE_MIME = /^(image\/(jpeg|png|webp)|application\/pdf)$/i;

export function invoiceLikeAttachments(
  attachments: readonly AttachmentRef[],
): AttachmentRef[] {
  return attachments.filter((item) => INVOICE_MIME.test(item.mimeType));
}

// ---------------------------------------------------------------------------------------------
// WhatsApp Cloud API webhook (field "messages"): text, image and document messages.
// ---------------------------------------------------------------------------------------------

const waMedia = z
  .object({
    id: z.string().max(128),
    mime_type: z.string().max(100).optional(),
    filename: z.string().max(200).optional(),
    caption: z.string().max(3000).optional(),
  })
  .passthrough();

const waWebhookSchema = z.object({
  entry: z
    .array(
      z.object({
        changes: z
          .array(
            z.object({
              value: z
                .object({
                  metadata: z
                    .object({ phone_number_id: z.string().max(40) })
                    .passthrough()
                    .optional(),
                  contacts: z
                    .array(
                      z
                        .object({
                          wa_id: z.string().max(20).optional(),
                          profile: z
                            .object({ name: z.string().max(200).optional() })
                            .optional(),
                        })
                        .passthrough(),
                    )
                    .optional(),
                  messages: z
                    .array(
                      z
                        .object({
                          id: z.string().max(128),
                          from: z.string().max(20),
                          timestamp: z.string().max(20).optional(),
                          type: z.string().max(30),
                          text: z.object({ body: z.string() }).optional(),
                          button: z.object({ text: z.string() }).optional(),
                          image: waMedia.optional(),
                          document: waMedia.optional(),
                        })
                        .passthrough(),
                    )
                    .optional(),
                })
                .passthrough(),
            }),
          )
          .default([]),
      }),
    )
    .default([]),
});

function fromSeconds(value: string | number | undefined): Date {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0
    ? new Date(seconds * 1000)
    : new Date();
}

export function parseWhatsAppWebhook(body: unknown): {
  phoneNumberIds: string[];
  messages: NormalizedInbound[];
} {
  const parsed = waWebhookSchema.safeParse(body);
  const messages: NormalizedInbound[] = [];
  const phoneNumberIds = new Set<string>();
  if (!parsed.success) return { phoneNumberIds: [], messages };
  for (const entry of parsed.data.entry) {
    for (const change of entry.changes) {
      const value = change.value;
      if (value.metadata?.phone_number_id) {
        phoneNumberIds.add(value.metadata.phone_number_id);
      }
      for (const message of value.messages ?? []) {
        if (!/^[1-9]\d{7,14}$/.test(message.from)) continue;
        const media = message.image ?? message.document;
        const attachments: AttachmentRef[] = media
          ? [
              {
                ref: media.id,
                mimeType:
                  media.mime_type ??
                  (message.image ? "image/jpeg" : "application/octet-stream"),
                filename:
                  media.filename ??
                  (message.image ? "whatsapp-photo.jpg" : "whatsapp-file"),
              },
            ]
          : [];
        const text =
          message.text?.body ?? message.button?.text ?? media?.caption ?? "";
        if (!text.trim() && !attachments.length) continue;
        const contact = value.contacts?.find(
          (item) => item.wa_id === message.from,
        );
        messages.push({
          connectorId: "whatsapp",
          externalId: message.id,
          senderKey: `+${message.from}`,
          senderLabel: contact?.profile?.name?.slice(0, 120),
          text: text.slice(0, MAX_TEXT_CHARS),
          attachments,
          receivedAt: fromSeconds(message.timestamp),
        });
      }
    }
  }
  return { phoneNumberIds: [...phoneNumberIds], messages };
}

// ---------------------------------------------------------------------------------------------
// Messenger Platform and Instagram Messaging webhooks (object "page" / "instagram").
// ---------------------------------------------------------------------------------------------

const messagingSchema = z.object({
  object: z.string().max(20),
  entry: z
    .array(
      z.object({
        id: z.string().max(40),
        messaging: z
          .array(
            z
              .object({
                sender: z.object({ id: z.string().max(40) }),
                recipient: z.object({ id: z.string().max(40) }),
                timestamp: z.number().optional(),
                message: z
                  .object({
                    mid: z.string().max(200),
                    text: z.string().optional(),
                    is_echo: z.boolean().optional(),
                    attachments: z
                      .array(
                        z
                          .object({
                            type: z.string().max(20),
                            payload: z
                              .object({ url: z.string().max(2000).optional() })
                              .passthrough()
                              .optional(),
                          })
                          .passthrough(),
                      )
                      .optional(),
                  })
                  .passthrough()
                  .optional(),
              })
              .passthrough(),
          )
          .default([]),
      }),
    )
    .default([]),
});

export function parseMessagingWebhook(body: unknown): {
  connectorId: "instagram" | "messenger" | null;
  accountIds: string[];
  messages: NormalizedInbound[];
} {
  const parsed = messagingSchema.safeParse(body);
  if (!parsed.success)
    return { connectorId: null, accountIds: [], messages: [] };
  const connectorId =
    parsed.data.object === "instagram"
      ? "instagram"
      : parsed.data.object === "page"
        ? "messenger"
        : null;
  if (!connectorId) return { connectorId, accountIds: [], messages: [] };
  const messages: NormalizedInbound[] = [];
  const accountIds = new Set<string>();
  for (const entry of parsed.data.entry) {
    accountIds.add(entry.id);
    for (const event of entry.messaging) {
      const message = event.message;
      // Echoes are our own replies coming back; the sender is the account itself.
      if (!message || message.is_echo || event.sender.id === entry.id) continue;
      const attachments: AttachmentRef[] = (message.attachments ?? [])
        .filter((item) => item.payload?.url)
        .map((item, index) => ({
          ref: item.payload!.url!,
          mimeType:
            item.type === "image"
              ? "image/jpeg"
              : item.type === "file"
                ? "application/pdf"
                : `${item.type}/unknown`,
          filename: `${connectorId}-${index + 1}${item.type === "image" ? ".jpg" : ""}`,
        }));
      const text = (message.text ?? "").slice(0, MAX_TEXT_CHARS);
      if (!text.trim() && !attachments.length) continue;
      messages.push({
        connectorId,
        externalId: message.mid,
        senderKey: event.sender.id,
        text,
        attachments,
        receivedAt: event.timestamp ? new Date(event.timestamp) : new Date(),
      });
    }
  }
  return { connectorId, accountIds: [...accountIds], messages };
}
