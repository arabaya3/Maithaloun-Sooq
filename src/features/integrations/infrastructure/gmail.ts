import "server-only";

import type { MessageSender } from "@/features/shop-assistant/domain/transport";

import {
  buildPlainEmail,
  isAutomatedSender,
  parseAddress,
  replySubject,
  stripQuotedReply,
} from "../domain/mail";
import { MAX_TEXT_CHARS, type NormalizedInbound } from "../domain/inbound";
import {
  ConnectorApiError,
  MAX_ATTACHMENT_BYTES,
  requestJson,
  type FetchLike,
} from "./http";

/**
 * Gmail through Google OAuth: read-only access to find invoices and questions, and the send
 * scope for replies. The owner signs in on accounts.google.com; we keep only the refresh token.
 */
export const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.send",
] as const;

export interface GoogleApp {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetch?: FetchLike;
}

const API = "https://gmail.googleapis.com/gmail/v1/users/me";

function fetcher(app: GoogleApp): FetchLike {
  return app.fetch ?? ((url, init) => fetch(url, init));
}

export function googleAuthUrl(app: GoogleApp, state: string): string {
  const params = new URLSearchParams({
    client_id: app.clientId,
    redirect_uri: app.redirectUri,
    response_type: "code",
    scope: GMAIL_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

export async function exchangeGoogleCode(
  app: GoogleApp,
  code: string,
): Promise<{ refreshToken: string; accessToken: string }> {
  const body = await requestJson<{
    refresh_token?: string;
    access_token?: string;
  }>(fetcher(app), "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: app.clientId,
      client_secret: app.clientSecret,
      redirect_uri: app.redirectUri,
      grant_type: "authorization_code",
    }),
    errorCode: "GOOGLE_CODE_EXCHANGE_FAILED",
  });
  if (!body.refresh_token || !body.access_token) {
    throw new ConnectorApiError("GOOGLE_NO_REFRESH_TOKEN");
  }
  return { refreshToken: body.refresh_token, accessToken: body.access_token };
}

export async function googleAccessToken(
  app: GoogleApp,
  refreshToken: string,
): Promise<string> {
  const body = await requestJson<{ access_token?: string }>(
    fetcher(app),
    "https://oauth2.googleapis.com/token",
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        refresh_token: refreshToken,
        client_id: app.clientId,
        client_secret: app.clientSecret,
        grant_type: "refresh_token",
      }),
      errorCode: "GOOGLE_REFRESH_FAILED",
    },
  );
  if (!body.access_token) throw new ConnectorApiError("GOOGLE_REFRESH_FAILED");
  return body.access_token;
}

export async function gmailAddress(
  app: GoogleApp,
  accessToken: string,
): Promise<string> {
  const body = await requestJson<{ emailAddress?: string }>(
    fetcher(app),
    `${API}/profile`,
    {
      headers: { authorization: `Bearer ${accessToken}` },
      errorCode: "GMAIL_PROFILE_FAILED",
    },
  );
  if (!body.emailAddress) throw new ConnectorApiError("GMAIL_PROFILE_FAILED");
  return body.emailAddress.toLowerCase();
}

interface GmailPart {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { attachmentId?: string; data?: string; size?: number };
  parts?: GmailPart[];
}

function walk(part: GmailPart, visit: (part: GmailPart) => void) {
  visit(part);
  for (const child of part.parts ?? []) walk(child, visit);
}

/** Turns one Gmail API message (format=full) into the shared inbound shape. */
export function normalizeGmailMessage(
  message: {
    id: string;
    threadId?: string;
    internalDate?: string;
    payload?: GmailPart;
  },
  ownAddress: string,
): NormalizedInbound | null {
  const payload = message.payload;
  if (!payload) return null;
  const headers = Object.fromEntries(
    (payload.headers ?? []).map((header) => [
      header.name.toLowerCase(),
      header.value,
    ]),
  );
  const from = parseAddress(headers["from"] ?? "");
  if (
    !from ||
    from.address === ownAddress ||
    isAutomatedSender(from.address, headers)
  ) {
    return null;
  }
  let text = "";
  const attachments: NormalizedInbound["attachments"] = [];
  walk(payload, (part) => {
    if (part.filename && part.body?.attachmentId) {
      if ((part.body.size ?? 0) <= MAX_ATTACHMENT_BYTES) {
        attachments.push({
          ref: part.body.attachmentId,
          mimeType: (part.mimeType ?? "application/octet-stream").toLowerCase(),
          filename: part.filename.slice(0, 200),
          sizeBytes: part.body.size,
        });
      }
    } else if (!text && part.mimeType === "text/plain" && part.body?.data) {
      text = Buffer.from(part.body.data, "base64url").toString("utf8");
    }
  });
  return {
    connectorId: "gmail",
    externalId: message.id,
    senderKey: from.address,
    senderLabel: from.name ?? undefined,
    subject: headers["subject"]?.slice(0, 300),
    text: stripQuotedReply(text).slice(0, MAX_TEXT_CHARS),
    attachments,
    receivedAt: message.internalDate
      ? new Date(Number(message.internalDate))
      : new Date(),
    replyRef: { messageId: headers["message-id"], threadId: message.threadId },
  };
}

export class GmailClient {
  constructor(
    private readonly app: GoogleApp,
    private readonly accessToken: string,
  ) {}

  private get(path: string) {
    return requestJson<Record<string, unknown>>(
      fetcher(this.app),
      `${API}/${path}`,
      {
        headers: { authorization: `Bearer ${this.accessToken}` },
        errorCode: "GMAIL_READ_FAILED",
      },
    );
  }

  /** Inbox messages after a moment, oldest first, at most `limit`. */
  async listSince(after: Date, limit = 20): Promise<string[]> {
    const q = `in:inbox -from:me after:${Math.floor(after.getTime() / 1000)}`;
    const body = (await this.get(
      `messages?${new URLSearchParams({ q, maxResults: String(limit) })}`,
    )) as { messages?: { id: string }[] };
    return (body.messages ?? []).map((item) => item.id).reverse();
  }

  async message(id: string) {
    return (await this.get(
      `messages/${encodeURIComponent(id)}?format=full`,
    )) as {
      id: string;
      threadId?: string;
      internalDate?: string;
      payload?: GmailPart;
    };
  }

  async attachment(messageId: string, attachmentId: string): Promise<Buffer> {
    const body = (await this.get(
      `messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
    )) as { data?: string };
    if (!body.data) throw new ConnectorApiError("GMAIL_ATTACHMENT_EMPTY");
    return Buffer.from(body.data, "base64url");
  }

  async send(raw: string, threadId?: string): Promise<string | null> {
    const body = await requestJson<{ id?: string }>(
      fetcher(this.app),
      `${API}/messages/send`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          raw: Buffer.from(raw, "utf8").toString("base64url"),
          ...(threadId ? { threadId } : {}),
        }),
        errorCode: "GMAIL_SEND_FAILED",
      },
    );
    return body.id ?? null;
  }
}

/** Replies by email; the thread and subject come from the customer's last message. */
export class EmailReplySender implements MessageSender {
  constructor(
    readonly provider: "gmail" | "email_imap",
    private readonly fromAddress: string,
    private readonly lastThread: (
      to: string,
    ) => Promise<{
      subject?: string;
      messageId?: string;
      threadId?: string;
    } | null>,
    private readonly transport: (
      raw: string,
      to: string,
      threadId?: string,
    ) => Promise<string | null>,
  ) {}

  async sendText(to: string, text: string) {
    const thread = await this.lastThread(to);
    const raw = buildPlainEmail({
      from: `MAYTHA MARKET <${this.fromAddress}>`,
      to,
      subject: replySubject(thread?.subject),
      text,
      inReplyTo: thread?.messageId,
    });
    return {
      providerMessageId: await this.transport(raw, to, thread?.threadId),
    };
  }
}
