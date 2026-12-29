import "server-only";

import type { MessageSender } from "@/features/shop-assistant/domain/transport";
import { logEvent } from "@/server/log/ops-log";

import type { ConnectorId } from "../domain/connectors";
import type { AttachmentRef, NormalizedInbound } from "../domain/inbound";
import {
  EmailReplySender,
  GmailClient,
  googleAccessToken,
  normalizeGmailMessage,
  type GoogleApp,
} from "../infrastructure/gmail";
import { ConnectorApiError } from "../infrastructure/http";
import {
  downloadImapAttachment,
  fetchNewImapMessages,
  sendSmtp,
  type ImapAccount,
} from "../infrastructure/imap-mail";
import {
  downloadMessagingAttachment,
  downloadWhatsAppMedia,
  metaAppFromEnv,
  PageMessagingSender,
  WhatsAppCloudSender,
} from "../infrastructure/meta";
import type {
  ActiveConnection,
  IntegrationService,
} from "./integration-service";

/** Replies in fake mode are kept here (and in the inbox), never sent anywhere. */
export class FakeChannelSender implements MessageSender {
  static readonly sent: { provider: string; to: string; text: string }[] = [];

  constructor(readonly provider: string) {}

  async sendText(to: string, text: string) {
    FakeChannelSender.sent.push({ provider: this.provider, to, text });
    logEvent("info", "integrations.fake_reply", {
      provider: this.provider,
      chars: text.length,
    });
    return { providerMessageId: null };
  }
}

export function googleAppFromEnv(
  environment: Record<string, string | undefined> = process.env,
): GoogleApp | null {
  const clientId = environment.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = environment.GOOGLE_CLIENT_SECRET?.trim();
  const origin = environment.APP_ORIGIN?.trim();
  if (!clientId || !clientSecret || !origin) return null;
  return {
    clientId,
    clientSecret,
    redirectUri: `${origin.replace(/\/$/, "")}/admin/api/integrations/google/callback`,
  };
}

function imapAccount(connection: ActiveConnection): ImapAccount {
  const config = connection.row.config;
  return {
    address: String(config.address ?? connection.row.externalAccountId ?? ""),
    imapHost: String(config.imapHost ?? ""),
    imapPort: Number(config.imapPort ?? 993),
    smtpHost: String(config.smtpHost ?? ""),
    smtpPort: Number(config.smtpPort ?? 465),
    password: connection.secrets.password ?? "",
  };
}

/**
 * The one place that knows how to talk to each platform: who replies, how files are fetched and
 * how mailboxes are polled. Fake connections answer from memory, so the pipeline runs locally.
 */
export class ChannelGateway {
  constructor(private readonly integrations: IntegrationService) {}

  sender(
    connectorId: ConnectorId,
    connection: ActiveConnection,
  ): MessageSender {
    if (connection.row.isFake) return new FakeChannelSender(connectorId);
    const meta = metaAppFromEnv();
    switch (connectorId) {
      case "whatsapp":
        if (!meta) throw new ConnectorApiError("META_NOT_CONFIGURED");
        return new WhatsAppCloudSender(
          meta,
          String(
            connection.row.config.phoneNumberId ??
              connection.row.externalAccountId,
          ),
          connection.secrets.token ?? "",
        );
      case "instagram":
      case "messenger":
        if (!meta) throw new ConnectorApiError("META_NOT_CONFIGURED");
        return new PageMessagingSender(
          connectorId,
          meta,
          String(connection.row.config.pageId ?? ""),
          connection.secrets.pageToken ?? "",
        );
      case "gmail": {
        const google = googleAppFromEnv();
        if (!google) throw new ConnectorApiError("GOOGLE_NOT_CONFIGURED");
        const address = connection.row.externalAccountId ?? "";
        return new EmailReplySender(
          "gmail",
          address,
          (to) => this.integrations.lastEmailThread("gmail", to),
          async (raw, _to, threadId) => {
            const token = await googleAccessToken(
              google,
              connection.secrets.refreshToken ?? "",
            );
            return new GmailClient(google, token).send(raw, threadId);
          },
        );
      }
      case "email_imap": {
        const account = imapAccount(connection);
        return new EmailReplySender(
          "email_imap",
          account.address,
          (to) => this.integrations.lastEmailThread("email_imap", to),
          async (raw, to) => {
            await sendSmtp(account, to, raw);
            return null;
          },
        );
      }
    }
  }

  async attachment(
    connectorId: ConnectorId,
    connection: ActiveConnection,
    event: { externalId: string; payload: Record<string, unknown> },
    attachment: AttachmentRef,
  ): Promise<Buffer> {
    const inline = (event.payload.inline ?? {}) as Record<string, string>;
    if (connection.row.isFake || inline[attachment.ref]) {
      const data = inline[attachment.ref];
      if (!data) throw new ConnectorApiError("ATTACHMENT_NOT_FOUND");
      return Buffer.from(data, "base64");
    }
    const meta = metaAppFromEnv();
    switch (connectorId) {
      case "whatsapp":
        if (!meta) throw new ConnectorApiError("META_NOT_CONFIGURED");
        return (
          await downloadWhatsAppMedia(
            meta,
            attachment.ref,
            connection.secrets.token ?? "",
          )
        ).bytes;
      case "instagram":
      case "messenger":
        if (!meta) throw new ConnectorApiError("META_NOT_CONFIGURED");
        return (await downloadMessagingAttachment(meta, attachment.ref)).bytes;
      case "gmail": {
        const google = googleAppFromEnv();
        if (!google) throw new ConnectorApiError("GOOGLE_NOT_CONFIGURED");
        const token = await googleAccessToken(
          google,
          connection.secrets.refreshToken ?? "",
        );
        return new GmailClient(google, token).attachment(
          event.externalId,
          attachment.ref,
        );
      }
      case "email_imap":
        return downloadImapAttachment(imapAccount(connection), attachment.ref);
    }
  }

  /** New mail since the last poll. Webhook channels return nothing here. */
  async poll(
    connectorId: ConnectorId,
    connection: ActiveConnection,
  ): Promise<NormalizedInbound[]> {
    if (connection.row.isFake) return [];
    if (connectorId === "gmail") {
      const google = googleAppFromEnv();
      if (!google) throw new ConnectorApiError("GOOGLE_NOT_CONFIGURED");
      const token = await googleAccessToken(
        google,
        connection.secrets.refreshToken ?? "",
      );
      const gmail = new GmailClient(google, token);
      // First poll looks back one day; later polls overlap by an hour, and the unique message id
      // makes the overlap harmless.
      const since = connection.row.lastSyncAt
        ? new Date(connection.row.lastSyncAt.getTime() - 60 * 60_000)
        : new Date(Date.now() - 24 * 60 * 60_000);
      const ids = await gmail.listSince(since);
      const messages: NormalizedInbound[] = [];
      for (const id of ids) {
        const normalized = normalizeGmailMessage(
          await gmail.message(id),
          connection.row.externalAccountId ?? "",
        );
        if (normalized) messages.push(normalized);
      }
      await this.integrations.updateConfig("gmail", {});
      return messages;
    }
    if (connectorId === "email_imap") {
      const lastUid = Number(connection.row.config.lastUid ?? 0);
      const { messages, lastUid: next } = await fetchNewImapMessages(
        imapAccount(connection),
        Number.isFinite(lastUid) ? lastUid : 0,
      );
      await this.integrations.updateConfig("email_imap", { lastUid: next });
      return messages;
    }
    return [];
  }
}
