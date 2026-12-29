import "server-only";

import { DEFAULT_GRAPH_VERSION } from "@/features/social/infrastructure/meta-graph-client";
import type { MessageSender } from "@/features/shop-assistant/domain/transport";

import {
  ConnectorApiError,
  downloadBytes,
  requestJson,
  type FetchLike,
} from "./http";

/**
 * Meta Graph API calls for WhatsApp Cloud API (Embedded Signup), Messenger and Instagram
 * Messaging. Only official endpoints and OAuth codes are used; no password ever reaches us.
 */
export interface MetaApp {
  appId: string;
  appSecret: string;
  graphVersion?: string;
  fetch?: FetchLike;
}

function graph(app: MetaApp, path: string): string {
  return `https://graph.facebook.com/${app.graphVersion || DEFAULT_GRAPH_VERSION}/${path}`;
}

function fetcher(app: MetaApp): FetchLike {
  return app.fetch ?? ((url, init) => fetch(url, init));
}

export function metaAppFromEnv(
  environment: Record<string, string | undefined> = process.env,
): MetaApp | null {
  const appId = environment.META_APP_ID?.trim();
  const appSecret = environment.META_APP_SECRET?.trim();
  if (!appId || !appSecret) return null;
  return {
    appId,
    appSecret,
    graphVersion: environment.META_GRAPH_VERSION?.trim() || undefined,
  };
}

/** Embedded Signup returns a code to the browser; the server swaps it for a business token. */
export async function exchangeCode(
  app: MetaApp,
  code: string,
  redirectUri?: string,
): Promise<string> {
  const params = new URLSearchParams({
    client_id: app.appId,
    client_secret: app.appSecret,
    code,
    ...(redirectUri ? { redirect_uri: redirectUri } : {}),
  });
  const body = await requestJson<{ access_token?: string }>(
    fetcher(app),
    `${graph(app, "oauth/access_token")}?${params}`,
    { errorCode: "META_CODE_EXCHANGE_FAILED" },
  );
  if (!body.access_token)
    throw new ConnectorApiError("META_CODE_EXCHANGE_FAILED");
  return body.access_token;
}

/** Subscribes our app to the customer's WhatsApp Business Account, so its messages reach the webhook. */
export async function subscribeWaba(
  app: MetaApp,
  wabaId: string,
  token: string,
): Promise<void> {
  await requestJson(
    fetcher(app),
    graph(app, `${encodeURIComponent(wabaId)}/subscribed_apps`),
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      errorCode: "META_WABA_SUBSCRIBE_FAILED",
    },
  );
}

/**
 * Registers the number for Cloud API messaging with a two-step PIN. A number already registered
 * (or onboarded with the WhatsApp Business app, «Coexistence») answers with an error we ignore.
 */
export async function registerPhone(
  app: MetaApp,
  phoneNumberId: string,
  token: string,
  pin: string,
): Promise<boolean> {
  try {
    await requestJson(
      fetcher(app),
      graph(app, `${encodeURIComponent(phoneNumberId)}/register`),
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ messaging_product: "whatsapp", pin }),
        errorCode: "META_PHONE_REGISTER_FAILED",
      },
    );
    return true;
  } catch {
    return false;
  }
}

export async function phoneDetails(
  app: MetaApp,
  phoneNumberId: string,
  token: string,
): Promise<{ displayPhoneNumber: string | null; verifiedName: string | null }> {
  const body = await requestJson<{
    display_phone_number?: string;
    verified_name?: string;
  }>(
    fetcher(app),
    `${graph(app, encodeURIComponent(phoneNumberId))}?fields=display_phone_number,verified_name`,
    {
      headers: { authorization: `Bearer ${token}` },
      errorCode: "META_PHONE_LOOKUP_FAILED",
    },
  );
  return {
    displayPhoneNumber: body.display_phone_number ?? null,
    verifiedName: body.verified_name ?? null,
  };
}

/** WhatsApp media: the id resolves to a short-lived URL that must be fetched with the token. */
export async function downloadWhatsAppMedia(
  app: MetaApp,
  mediaId: string,
  token: string,
): Promise<{ bytes: Buffer; mimeType: string }> {
  const meta = await requestJson<{ url?: string; mime_type?: string }>(
    fetcher(app),
    graph(app, encodeURIComponent(mediaId)),
    {
      headers: { authorization: `Bearer ${token}` },
      errorCode: "META_MEDIA_LOOKUP_FAILED",
    },
  );
  if (!meta.url || !isMetaCdnUrl(meta.url)) {
    throw new ConnectorApiError("META_MEDIA_LOOKUP_FAILED");
  }
  const file = await downloadBytes(fetcher(app), meta.url, {
    headers: { authorization: `Bearer ${token}` },
  });
  return { bytes: file.bytes, mimeType: meta.mime_type ?? file.mimeType };
}

const META_CDN_HOSTS = [
  "lookaside.fbsbx.com",
  ".fbcdn.net",
  ".cdninstagram.com",
  ".fbsbx.com",
];

/** Attachment URLs come from a webhook body; only Meta's own file hosts are fetched (no SSRF). */
export function isMetaCdnUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;
    return META_CDN_HOSTS.some((host) =>
      host.startsWith(".")
        ? url.hostname.endsWith(host)
        : url.hostname === host,
    );
  } catch {
    return false;
  }
}

export async function downloadMessagingAttachment(
  app: MetaApp,
  url: string,
): Promise<{ bytes: Buffer; mimeType: string }> {
  if (!isMetaCdnUrl(url))
    throw new ConnectorApiError("ATTACHMENT_HOST_REFUSED");
  return downloadBytes(fetcher(app), url);
}

/** Subscribes the Page (and its linked Instagram account) to message webhooks. */
export async function subscribePage(
  app: MetaApp,
  pageId: string,
  pageToken: string,
): Promise<void> {
  const params = new URLSearchParams({
    subscribed_fields: "messages",
    access_token: pageToken,
  });
  await requestJson(
    fetcher(app),
    `${graph(app, `${encodeURIComponent(pageId)}/subscribed_apps`)}?${params}`,
    { method: "POST", errorCode: "META_PAGE_SUBSCRIBE_FAILED" },
  );
}

export async function linkedInstagramAccount(
  app: MetaApp,
  pageId: string,
  pageToken: string,
): Promise<{ id: string; username: string | null } | null> {
  const params = new URLSearchParams({
    fields: "instagram_business_account{id,username}",
    access_token: pageToken,
  });
  const body = await requestJson<{
    instagram_business_account?: { id?: string; username?: string };
  }>(fetcher(app), `${graph(app, encodeURIComponent(pageId))}?${params}`, {
    errorCode: "META_INSTAGRAM_LOOKUP_FAILED",
  });
  const account = body.instagram_business_account;
  return account?.id
    ? { id: account.id, username: account.username ?? null }
    : null;
}

/** WhatsApp replies through the connected number. */
export class WhatsAppCloudSender implements MessageSender {
  readonly provider = "whatsapp";

  constructor(
    private readonly app: MetaApp,
    private readonly phoneNumberId: string,
    private readonly token: string,
  ) {}

  async sendText(to: string, text: string) {
    const body = await requestJson<{ messages?: { id?: string }[] }>(
      fetcher(this.app),
      graph(this.app, `${encodeURIComponent(this.phoneNumberId)}/messages`),
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: to.replace(/^\+/, ""),
          type: "text",
          text: { preview_url: true, body: text.slice(0, 4096) },
        }),
        errorCode: "WHATSAPP_SEND_FAILED",
      },
    );
    return { providerMessageId: body.messages?.[0]?.id ?? null };
  }
}

/** Messenger and Instagram replies go through the Page's Send API with the Page token. */
export class PageMessagingSender implements MessageSender {
  constructor(
    readonly provider: "messenger" | "instagram",
    private readonly app: MetaApp,
    private readonly pageId: string,
    private readonly pageToken: string,
  ) {}

  async sendText(to: string, text: string) {
    const body = await requestJson<{ message_id?: string }>(
      fetcher(this.app),
      `${graph(this.app, `${encodeURIComponent(this.pageId)}/messages`)}?access_token=${encodeURIComponent(this.pageToken)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          recipient: { id: to },
          messaging_type: "RESPONSE",
          message: { text: text.slice(0, 1000) },
        }),
        errorCode: "PAGE_SEND_FAILED",
      },
    );
    return { providerMessageId: body.message_id ?? null };
  }
}
