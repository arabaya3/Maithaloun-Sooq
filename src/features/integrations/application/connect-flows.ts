import "server-only";

import { randomInt } from "node:crypto";

import { z } from "zod";

import type { AdminActor } from "@/features/admin/domain/admin-actor";
import {
  choosePage,
  pagesFromLoginCode,
} from "@/features/social/infrastructure/meta-oauth";

import type { ConnectorId } from "../domain/connectors";
import { exchangeGoogleCode, gmailAddress } from "../infrastructure/gmail";
import { ConnectorApiError } from "../infrastructure/http";
import {
  validImapAccount,
  verifyImapLogin,
  type ImapAccount,
} from "../infrastructure/imap-mail";
import {
  exchangeCode,
  linkedInstagramAccount,
  metaAppFromEnv,
  phoneDetails,
  registerPhone,
  subscribePage,
  subscribeWaba,
} from "../infrastructure/meta";
import { googleAppFromEnv } from "./channel-gateway";
import {
  IntegrationError,
  type IntegrationService,
} from "./integration-service";

export const embeddedSignupSchema = z
  .object({
    code: z.string().min(10).max(2000),
    wabaId: z.string().regex(/^\d{5,25}$/),
    phoneNumberId: z.string().regex(/^\d{5,25}$/),
  })
  .strict();

export const imapFormSchema = z.object({
  address: z.email().max(254),
  imapHost: z.string().trim().min(3).max(253),
  imapPort: z.coerce.number().int().min(1).max(65535).default(993),
  smtpHost: z.string().trim().min(3).max(253),
  smtpPort: z.coerce.number().int().min(1).max(65535).default(465),
  password: z.string().min(4).max(200),
});

/**
 * The connect step of each connector. Every flow ends in IntegrationService.connect, which seals
 * the tokens and writes the audit entry. None of them ever sees a platform password: Meta and
 * Google hand us a one-time code; IMAP uses the provider's app password.
 */
export class ConnectFlows {
  constructor(private readonly integrations: IntegrationService) {}

  /** Fake mode: a pretend account, so the whole pipeline can be tried locally. */
  async connectFake(
    actor: AdminActor,
    connectorId: ConnectorId,
  ): Promise<void> {
    if (!this.integrations.fakeMode())
      throw new IntegrationError("needs_setup");
    const accounts: Record<ConnectorId, string> = {
      whatsapp: "fake-phone-number-id",
      instagram: "fake-ig-account",
      messenger: "fake-page-id",
      gmail: "shop@example.test",
      email_imap: "orders@example.test",
    };
    await this.integrations.connect(actor, connectorId, {
      accountLabel: `تجريبي · ${accounts[connectorId]}`,
      externalAccountId: accounts[connectorId],
      secrets: { token: "fake" },
      config: { pageId: accounts[connectorId] },
      isFake: true,
    });
  }

  async connectWhatsApp(actor: AdminActor, input: unknown): Promise<string> {
    this.integrations.assertReady("whatsapp");
    const parsed = embeddedSignupSchema.safeParse(input);
    if (!parsed.success) throw new IntegrationError("connect_failed");
    const app = metaAppFromEnv();
    if (!app) throw new IntegrationError("needs_setup");
    const { code, wabaId, phoneNumberId } = parsed.data;
    const token = await exchangeCode(app, code);
    await subscribeWaba(app, wabaId, token);
    // A fresh two-step PIN, kept sealed so the owner never has to remember one.
    const pin = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const registered = await registerPhone(app, phoneNumberId, token, pin);
    const details = await phoneDetails(app, phoneNumberId, token).catch(
      () => null,
    );
    const label = [details?.verifiedName, details?.displayPhoneNumber]
      .filter(Boolean)
      .join(" · ");
    await this.integrations.connect(actor, "whatsapp", {
      accountLabel: label || `WhatsApp ${phoneNumberId.slice(-4)}`,
      externalAccountId: phoneNumberId,
      secrets: { token, ...(registered ? { pin } : {}) },
      config: { wabaId, phoneNumberId, registered },
    });
    return label;
  }

  /** Facebook Login for Business: the owner picks the Page; Instagram uses the Page's linked account. */
  async connectMetaPage(
    actor: AdminActor,
    connectorId: "messenger" | "instagram",
    code: string,
    redirectUri: string,
  ): Promise<void> {
    this.integrations.assertReady(connectorId);
    const app = metaAppFromEnv();
    if (!app) throw new IntegrationError("needs_setup");
    const pages = await pagesFromLoginCode(
      {
        appId: app.appId,
        appSecret: app.appSecret,
        redirectUri,
        graphVersion: app.graphVersion,
      },
      code,
    );
    const page = choosePage(
      pages,
      process.env.META_PAGE_ID?.trim() || undefined,
    );
    if (!page) throw new ConnectorApiError("META_NO_SINGLE_PAGE");
    await subscribePage(app, page.id, page.accessToken);
    if (connectorId === "messenger") {
      await this.integrations.connect(actor, "messenger", {
        accountLabel: page.name,
        externalAccountId: page.id,
        secrets: { pageToken: page.accessToken },
        config: { pageId: page.id },
      });
      return;
    }
    const instagram = await linkedInstagramAccount(
      app,
      page.id,
      page.accessToken,
    );
    if (!instagram) throw new ConnectorApiError("META_NO_INSTAGRAM_ACCOUNT");
    await this.integrations.connect(actor, "instagram", {
      accountLabel: instagram.username ? `@${instagram.username}` : page.name,
      externalAccountId: instagram.id,
      secrets: { pageToken: page.accessToken },
      config: { pageId: page.id, instagramId: instagram.id },
    });
  }

  async connectGmail(actor: AdminActor, code: string): Promise<void> {
    this.integrations.assertReady("gmail");
    const app = googleAppFromEnv();
    if (!app) throw new IntegrationError("needs_setup");
    const tokens = await exchangeGoogleCode(app, code);
    const address = await gmailAddress(app, tokens.accessToken);
    await this.integrations.connect(actor, "gmail", {
      accountLabel: address,
      externalAccountId: address,
      secrets: { refreshToken: tokens.refreshToken },
    });
  }

  async connectImap(actor: AdminActor, form: unknown): Promise<void> {
    this.integrations.assertReady("email_imap");
    const parsed = imapFormSchema.safeParse(form);
    if (!parsed.success) throw new IntegrationError("connect_failed");
    const account: ImapAccount = {
      ...parsed.data,
      address: parsed.data.address.toLowerCase(),
    };
    if (!validImapAccount(account))
      throw new IntegrationError("connect_failed");
    const lastUid = await verifyImapLogin(account);
    await this.integrations.connect(actor, "email_imap", {
      accountLabel: account.address,
      externalAccountId: account.address,
      secrets: { password: account.password },
      config: {
        address: account.address,
        imapHost: account.imapHost,
        imapPort: account.imapPort,
        smtpHost: account.smtpHost,
        smtpPort: account.smtpPort,
        // Only mail that arrives from now on is read; the old inbox stays untouched.
        lastUid,
      },
    });
  }
}
