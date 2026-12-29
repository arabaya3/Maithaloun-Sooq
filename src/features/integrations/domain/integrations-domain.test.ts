import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  integrationKey,
  openSecrets,
  sealSecrets,
} from "../infrastructure/secret-box";
import {
  classifyByRules,
  fakeClassify,
  parseClassifierOutput,
} from "./classification";
import {
  connectorById,
  connectors,
  connectorStatus,
  missingEnv,
} from "./connectors";
import { parseMessagingWebhook, parseWhatsAppWebhook } from "./inbound";
import {
  buildPlainEmail,
  isAutomatedSender,
  parseAddress,
  replySubject,
  stripQuotedReply,
} from "./mail";
import {
  sameSecret,
  validMetaSignature,
  verifyChallenge,
} from "./webhook-signature";

describe("connector registry", () => {
  it("declares every connector once with Arabic names and env needs", () => {
    const ids = connectors.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const connector of connectors) {
      expect(connector.nameAr.length).toBeGreaterThan(2);
      expect(connector.requiredEnv).toContain("INTEGRATIONS_ENCRYPTION_KEY");
    }
  });

  it("needs setup until the server has the env, and fake mode stands in for it", () => {
    const whatsapp = connectorById("whatsapp")!;
    expect(connectorStatus(whatsapp, {}, null, false)).toBe("needs_setup");
    expect(missingEnv(whatsapp, { META_APP_ID: "1" }, false)).toContain(
      "META_APP_SECRET",
    );
    expect(connectorStatus(whatsapp, {}, null, true)).toBe("not_connected");
    const env = Object.fromEntries(
      whatsapp.requiredEnv.map((name) => [name, "x"]),
    );
    expect(connectorStatus(whatsapp, env, null, false)).toBe("not_connected");
    expect(connectorStatus(whatsapp, env, { status: "connected" }, false)).toBe(
      "connected",
    );
    expect(
      connectorStatus(whatsapp, env, { status: "disconnected" }, false),
    ).toBe("not_connected");
  });
});

describe("webhook signatures", () => {
  const secret = "app-secret";
  const body = JSON.stringify({ object: "page", entry: [] });
  const signed = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

  it("accepts only the exact body signed with the app secret", () => {
    expect(validMetaSignature(body, signed, secret)).toBe(true);
    expect(validMetaSignature(`${body} `, signed, secret)).toBe(false);
    expect(validMetaSignature(body, signed, "other")).toBe(false);
    expect(validMetaSignature(body, null, secret)).toBe(false);
    expect(validMetaSignature(body, "sha1=abc", secret)).toBe(false);
    expect(validMetaSignature(body, signed, "")).toBe(false);
  });

  it("echoes the challenge only for our verify token", () => {
    const ok = new URLSearchParams({
      "hub.mode": "subscribe",
      "hub.verify_token": "token-123",
      "hub.challenge": "42",
    });
    expect(verifyChallenge(ok, "token-123")).toBe("42");
    expect(verifyChallenge(ok, "other")).toBeNull();
    expect(verifyChallenge(ok, undefined)).toBeNull();
    expect(sameSecret("a", "ab")).toBe(false);
  });
});

describe("webhook parsing", () => {
  it("reads WhatsApp text and photo messages with the sender's number", () => {
    const parsed = parseWhatsAppWebhook({
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: "111" },
                contacts: [
                  { wa_id: "970591234567", profile: { name: "سلمى" } },
                ],
                messages: [
                  {
                    id: "wamid.1",
                    from: "970591234567",
                    timestamp: "1798000000",
                    type: "text",
                    text: { body: "مرحبا" },
                  },
                  {
                    id: "wamid.2",
                    from: "970591234567",
                    type: "image",
                    image: {
                      id: "media-9",
                      mime_type: "image/jpeg",
                      caption: "فاتورة اليوم",
                    },
                  },
                  {
                    id: "wamid.3",
                    from: "not-a-number",
                    type: "text",
                    text: { body: "x" },
                  },
                  { id: "wamid.4", from: "970591234567", type: "reaction" },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(parsed.phoneNumberIds).toEqual(["111"]);
    expect(parsed.messages).toHaveLength(2);
    expect(parsed.messages[0]).toMatchObject({
      senderKey: "+970591234567",
      senderLabel: "سلمى",
      text: "مرحبا",
    });
    expect(parsed.messages[1]!.attachments).toEqual([
      {
        ref: "media-9",
        mimeType: "image/jpeg",
        filename: "whatsapp-photo.jpg",
      },
    ]);
    expect(parsed.messages[1]!.text).toBe("فاتورة اليوم");
  });

  it("reads Messenger and Instagram messages and skips our own echoes", () => {
    const parsed = parseMessagingWebhook({
      object: "instagram",
      entry: [
        {
          id: "ig-1",
          messaging: [
            {
              sender: { id: "user-1" },
              recipient: { id: "ig-1" },
              timestamp: 1798000000000,
              message: { mid: "m1", text: "بكم الكلور؟" },
            },
            {
              sender: { id: "ig-1" },
              recipient: { id: "user-1" },
              message: { mid: "m2", text: "echo", is_echo: true },
            },
            {
              sender: { id: "user-2" },
              recipient: { id: "ig-1" },
              message: {
                mid: "m3",
                attachments: [
                  {
                    type: "image",
                    payload: { url: "https://scontent.cdninstagram.com/x.jpg" },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(parsed.connectorId).toBe("instagram");
    expect(parsed.accountIds).toEqual(["ig-1"]);
    expect(parsed.messages.map((item) => item.externalId)).toEqual([
      "m1",
      "m3",
    ]);
    expect(parsed.messages[1]!.attachments[0]!.mimeType).toBe("image/jpeg");
    expect(
      parseMessagingWebhook({ object: "user", entry: [] }).connectorId,
    ).toBeNull();
    expect(parseMessagingWebhook("garbage").messages).toEqual([]);
  });
});

describe("classification", () => {
  const photo = [{ ref: "1", mimeType: "image/jpeg", filename: "a.jpg" }];

  it("uses rules first: a known supplier's file is an invoice", () => {
    expect(
      classifyByRules(
        { text: "", attachments: photo },
        { knownSupplier: true },
      ),
    ).toEqual({ kind: "invoice", source: "rule" });
    expect(
      classifyByRules(
        { text: "هاي الفاتورة", attachments: photo },
        { knownSupplier: false },
      )?.kind,
    ).toBe("invoice");
    expect(
      classifyByRules(
        {
          text: "",
          subject: "Invoice 2041",
          attachments: [
            { ref: "1", mimeType: "application/pdf", filename: "a.pdf" },
          ],
        },
        { knownSupplier: false },
      )?.kind,
    ).toBe("invoice");
    expect(
      classifyByRules(
        { text: "بدي جل", attachments: [] },
        { knownSupplier: true },
      ),
    ).toBeNull();
    expect(
      classifyByRules({ text: "  ", attachments: [] }, { knownSupplier: false })
        ?.kind,
    ).toBe("other");
  });

  it("reads the model's answer strictly", () => {
    expect(parseClassifierOutput('{"kind":"order"}')).toBe("order");
    expect(parseClassifierOutput('Sure: {"kind": "question"}')).toBe(
      "question",
    );
    expect(parseClassifierOutput('{"kind":"refund"}')).toBe("other");
    expect(parseClassifierOutput("no json")).toBe("other");
  });

  it("has a fake classifier good enough for local runs", () => {
    expect(fakeClassify({ text: "بدي 2 كلور", attachments: [] })).toBe("order");
    expect(fakeClassify({ text: "كم سعر الجل؟", attachments: [] })).toBe(
      "question",
    );
    expect(fakeClassify({ text: "", attachments: photo })).toBe("invoice");
  });
});

describe("email helpers", () => {
  it("parses From headers and spots robots", () => {
    expect(parseAddress('"Abu Ali" <Supplier@Example.com>')).toEqual({
      address: "supplier@example.com",
      name: "Abu Ali",
    });
    expect(parseAddress("a@b.co")).toEqual({ address: "a@b.co", name: null });
    expect(parseAddress("nonsense")).toBeNull();
    expect(isAutomatedSender("no-reply@shop.com")).toBe(true);
    expect(
      isAutomatedSender("ali@shop.com", { "List-Unsubscribe": "<x>" }),
    ).toBe(true);
    expect(isAutomatedSender("ali@shop.com", { "Auto-Submitted": "no" })).toBe(
      false,
    );
  });

  it("builds a threaded UTF-8 reply with no header injection", () => {
    const raw = buildPlainEmail({
      from: "MAYTHA <shop@maytha.app>",
      to: "c@x.com",
      subject: "Re: طلب\r\nBcc: evil@x.com",
      text: "أهلاً",
      inReplyTo: "<abc@x.com>",
    });
    expect(raw).not.toMatch(/\r\nBcc:/);
    expect(raw).toContain("In-Reply-To: <abc@x.com>");
    expect(raw).toContain("Auto-Submitted: auto-replied");
    const body = raw.split("\r\n\r\n")[1]!.replace(/\r\n/g, "");
    expect(Buffer.from(body, "base64").toString("utf8")).toBe("أهلاً");
    expect(replySubject("Re: x")).toBe("Re: x");
    expect(replySubject("طلب")).toBe("Re: طلب");
  });

  it("drops quoted history from replies", () => {
    expect(stripQuotedReply("بدي كمان وحدة\n\nOn Mon, Ali wrote:\n> old")).toBe(
      "بدي كمان وحدة",
    );
  });
});

describe("secret box", () => {
  it("seals and opens secrets; a wrong key cannot open them", () => {
    const key = Buffer.alloc(32, 7);
    const sealed = sealSecrets({ token: "EAAG-secret" }, key);
    expect(sealed).not.toContain("EAAG");
    expect(openSecrets(sealed, key)).toEqual({ token: "EAAG-secret" });
    expect(() => openSecrets(sealed, Buffer.alloc(32, 8))).toThrow();
  });

  it("needs a real key outside fake mode", () => {
    expect(() => integrationKey({}, false)).toThrow();
    expect(integrationKey({}, true)).toHaveLength(32);
    expect(
      integrationKey(
        { INTEGRATIONS_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64") },
        false,
      ),
    ).toHaveLength(32);
  });
});
