import { createHmac } from "node:crypto";

import { count, eq } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { AdminActor } from "@/features/admin/domain/admin-actor";
import {
  ChannelGateway,
  FakeChannelSender,
} from "@/features/integrations/application/channel-gateway";
import { ConnectFlows } from "@/features/integrations/application/connect-flows";
import { InboundPipeline } from "@/features/integrations/application/inbound-pipeline";
import { IntegrationService } from "@/features/integrations/application/integration-service";
import { recordMetaWebhook } from "@/features/integrations/application/meta-webhook";
import { fakeClassify } from "@/features/integrations/domain/classification";
import { validMetaSignature } from "@/features/integrations/domain/webhook-signature";
import { OrderService } from "@/features/orders/application/order-service";
import { StoreContactService } from "@/features/orders/application/store-contact-service";
import { ExtractionService } from "@/features/purchasing/application/extraction-service";
import { PurchaseService } from "@/features/purchasing/application/purchase-service";
import {
  ShopAssistantService,
  type AiTurn,
} from "@/features/shop-assistant/application/shop-assistant-service";
import * as schema from "@/server/db/schema";
import type { PrivateDocumentStore } from "@/server/storage/private-documents";
import {
  resetTestDatabase,
  testDatabaseConnection,
} from "@/test/test-database";

import { createOwnerActor } from "./support";

const { db, client } = testDatabaseConnection;

const files = new Map<string, Buffer>();
const store: PrivateDocumentStore = {
  async put(objectPath, bytes) {
    files.set(objectPath, bytes);
    return { provider: "local", bucket: "memory", path: objectPath };
  },
  async read(location) {
    return files.get(location.path)!;
  },
  signedUrl: async () => null,
  remove: async (location) => {
    files.delete(location.path);
  },
};
const extraction = new ExtractionService(
  db,
  new PurchaseService(db),
  () => store,
);
const extractor = {
  model: "test-model",
  extract: async () => ({
    supplierName: "مورد واتساب",
    invoiceNumber: "WA-1",
    invoiceDate: "2026-12-01",
    currency: "₪",
    printedTotal: "20.00",
    discount: null,
    tax: null,
    paidAmount: null,
    paymentStatus: "unpaid",
    headerConfidence: 0.9,
    lines: [
      {
        description: "كلور",
        barcode: null,
        sku: null,
        size: null,
        quantity: "4",
        unit: null,
        unitPrice: "5.00",
        lineTotal: "20.00",
        confidence: 0.9,
      },
    ],
    warnings: [],
  }),
};

const integrations = new IntegrationService(
  db,
  () => ({}),
  () => true,
);
const gateway = new ChannelGateway(integrations);
const notifications: { type: string; dedupeKey: string; href: string }[] = [];
const pushes: string[] = [];

// The assistant's AI turn, scripted: it builds a cart, asks for confirmation, and the customer says yes.
function scriptedAi(): AiTurn {
  return async (context) => {
    await context.saveCart([
      {
        productId: "general-cleaner",
        variantId: "general-cleaner--default",
        quantity: 2,
      },
    ]);
    const prepared = await context.prepareOrder({
      name: "سلمى",
      deliveryNote: "حارة الجامع قرب الدوار",
      phone: "0591234567",
    });
    return prepared.ok ? prepared.message : prepared.code;
  };
}

const assistant = new ShopAssistantService(
  db,
  new OrderService(db),
  scriptedAi(),
  "https://maytha.example",
  {
    realOrdersEnabled: () => false,
  },
);

const pipeline = new InboundPipeline({
  database: db,
  integrations,
  gateway,
  classify: async (message) => fakeClassify(message),
  createInvoiceJob: (actor, input) =>
    extraction.createInvoiceJob(actor, input, extractor),
  handleCustomer: (inbound, sender, options) =>
    assistant.handleInbound(inbound, sender, options),
  notify: async (input) => {
    notifications.push(input);
  },
  pushOrder: async (reference) => {
    pushes.push(reference);
  },
  autoReplyAllowed: (_id, connection) => connection.row.isFake,
});

let owner: AdminActor;
let photo: Buffer;

beforeAll(async () => {
  await resetTestDatabase();
  owner = await createOwnerActor();
  await new StoreContactService(db).setWhatsAppNumber(owner, {
    countryCode: "972",
    nationalNumber: "0599105456",
  });
  photo = await sharp({
    create: { width: 400, height: 600, channels: 3, background: "#ffffff" },
  })
    .jpeg()
    .toBuffer();
});

beforeEach(async () => {
  await client.unsafe(
    "TRUNCATE TABLE integration_events, integration_connections, shop_conversations CASCADE",
  );
  notifications.length = 0;
  pushes.length = 0;
  FakeChannelSender.sent.length = 0;
});

afterAll(async () => {
  await client.end();
});

describe("integrations", () => {
  it("connects and disconnects with sealed secrets and an audit entry each time", async () => {
    await new ConnectFlows(integrations).connectFake(owner, "whatsapp");
    const [row] = await db.select().from(schema.integrationConnections);
    expect(row!.status).toBe("connected");
    expect(row!.secretsSealed).toMatch(/^v1\./);
    expect(row!.secretsSealed).not.toContain("fake");
    await integrations.disconnect(owner, "whatsapp");
    const [after] = await db.select().from(schema.integrationConnections);
    expect(after!.status).toBe("disconnected");
    expect(after!.secretsSealed).toBeNull();
    const audit = await db
      .select({ action: schema.adminAuditEvents.actionType })
      .from(schema.adminAuditEvents)
      .where(eq(schema.adminAuditEvents.entityType, "integration"));
    expect(audit.map((item) => item.action).sort()).toEqual([
      "integration_connect",
      "integration_disconnect",
    ]);
  });

  it("stores a signed webhook once, and only for the connected account", async () => {
    await new ConnectFlows(integrations).connectFake(owner, "whatsapp");
    const body = {
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: "fake-phone-number-id" },
                messages: [
                  {
                    id: "wamid.dup",
                    from: "970591234567",
                    type: "text",
                    text: { body: "مرحبا" },
                  },
                ],
              },
            },
          ],
        },
      ],
    };
    const raw = JSON.stringify(body);
    const signature = `sha256=${createHmac("sha256", "secret").update(raw).digest("hex")}`;
    expect(validMetaSignature(raw, signature, "secret")).toBe(true);
    expect(
      validMetaSignature(raw.replace("مرحبا", "x"), signature, "secret"),
    ).toBe(false);

    expect(await recordMetaWebhook(integrations, body)).toHaveLength(1);
    // Meta redelivers: nothing new is stored.
    expect(await recordMetaWebhook(integrations, body)).toHaveLength(0);
    const foreign = structuredClone(body);
    foreign.entry[0]!.changes[0]!.value.metadata.phone_number_id =
      "someone-else";
    foreign.entry[0]!.changes[0]!.value.messages[0]!.id = "wamid.other";
    expect(await recordMetaWebhook(integrations, foreign)).toHaveLength(0);
    const [{ value }] = await db
      .select({ value: count() })
      .from(schema.integrationEvents);
    expect(value).toBe(1);
  });

  it("turns a WhatsApp invoice photo into a draft for review, never into stock", async () => {
    await new ConnectFlows(integrations).connectFake(owner, "whatsapp");
    const before = await db
      .select({ value: count() })
      .from(schema.stockMovements);
    const id = await integrations.record(
      {
        connectorId: "whatsapp",
        externalId: "wamid.invoice",
        senderKey: "+970590000000",
        text: "فاتورة اليوم",
        attachments: [
          { ref: "p1", mimeType: "image/jpeg", filename: "invoice.jpg" },
        ],
        receivedAt: new Date(),
      },
      { p1: photo.toString("base64") },
    );
    const result = await pipeline.process(id!);
    expect(result).toMatchObject({ status: "done", kind: "invoice" });
    const [job] = await db
      .select()
      .from(schema.extractionJobs)
      .where(eq(schema.extractionJobs.id, result.extractionJobId!));
    expect(job!.status).toBe("needs_review");
    expect(notifications.map((item) => item.type)).toEqual([
      "supplier_invoice",
    ]);
    expect(notifications[0]!.href).toBe(`/admin/inventory/review/${job!.id}`);
    const afterRows = await db
      .select({ value: count() })
      .from(schema.stockMovements);
    expect(afterRows[0]!.value).toBe(before[0]!.value);
    // The photo was dropped from the event once processed; processing again is a no-op.
    const [event] = await db
      .select()
      .from(schema.integrationEvents)
      .where(eq(schema.integrationEvents.id, id!));
    expect(event!.payload).toEqual({});
    expect((await pipeline.process(id!)).status).toBe("skipped");
  });

  it("takes an Instagram order through confirmation into a real order with its channel", async () => {
    await new ConnectFlows(integrations).connectFake(owner, "instagram");
    const send = async (externalId: string, text: string) =>
      pipeline.process(
        (await integrations.record({
          connectorId: "instagram",
          externalId,
          senderKey: "ig-user-7",
          senderLabel: "salma.k",
          text,
          attachments: [],
          receivedAt: new Date(),
        }))!,
      );
    const first = await send("m-1", "بدي 2 منظف عام");
    expect(first.handled).toBe("ai");
    expect(FakeChannelSender.sent.at(-1)!.to).toBe("ig-user-7");
    const second = await send("m-2", "نعم");
    expect(second.handled).toBe("order");
    const [order] = await db.select().from(schema.orders);
    expect(order!.checkoutChannel).toBe("instagram");
    expect(order!.isTest).toBe(true);
    expect(pushes).toEqual([order!.publicReference]);
    const [conversation] = await db.select().from(schema.shopConversations);
    // The phone the customer typed in the chat is kept on the conversation (test orders mask it).
    expect(conversation).toMatchObject({
      channel: "instagram",
      channelUserId: "ig-user-7",
      customerE164: "+970591234567",
    });
  });

  it("ignores newsletters by email and keeps an email invoice for review", async () => {
    await new ConnectFlows(integrations).connectFake(owner, "gmail");
    const news = await integrations.record({
      connectorId: "gmail",
      externalId: "g-1",
      senderKey: "news@shop.example",
      subject: "Weekly news",
      text: "Our latest deals",
      attachments: [],
      receivedAt: new Date(),
    });
    expect((await pipeline.process(news!)).status).toBe("ignored");
    const pdfLike = await integrations.record(
      {
        connectorId: "gmail",
        externalId: "g-2",
        senderKey: "supplier@example.test",
        subject: "Invoice 2041",
        text: "Please find the invoice attached.",
        attachments: [
          { ref: "a1", mimeType: "image/jpeg", filename: "invoice.jpg" },
        ],
        receivedAt: new Date(),
      },
      { a1: photo.toString("base64") },
    );
    const result = await pipeline.process(pdfLike!);
    expect(result).toMatchObject({ status: "done", kind: "invoice" });
    expect(
      await integrations.sentInvoiceBefore("gmail", "supplier@example.test"),
    ).toBe(true);
  });
});
