import "server-only";

import {
  adminNotificationService,
  extractionService,
} from "@/features/admin/application/admin-services";
import {
  liveAssistantEnabled,
  shopAssistantService,
} from "@/features/shop-assistant/application/shop-assistant-instance";
import {
  assistantAnswers,
  assistantAudience,
} from "@/features/shop-assistant/domain/rollout";
import { getInvoiceExtractor } from "@/server/ai/invoice-extractor";
import { db } from "@/server/db/db";
import { testDoublesAllowed } from "@/server/env/isolated-test-server";

import { ChannelGateway } from "./channel-gateway";
import { classifyWithClaude } from "./claude-classifier";
import { ConnectFlows } from "./connect-flows";
import { InboundPipeline } from "./inbound-pipeline";
import { IntegrationService } from "./integration-service";

/** Fake connectors: a development machine only, with INTEGRATIONS_FAKE_MODE=1. */
export function integrationsFakeMode(): boolean {
  return testDoublesAllowed() && process.env.INTEGRATIONS_FAKE_MODE === "1";
}

export const integrationService = new IntegrationService(
  db,
  () => process.env,
  integrationsFakeMode,
);

export const channelGateway = new ChannelGateway(integrationService);

export const inboundPipeline = new InboundPipeline({
  database: db,
  integrations: integrationService,
  gateway: channelGateway,
  classify: classifyWithClaude,
  createInvoiceJob: (actor, input) =>
    extractionService.createInvoiceJob(actor, input, getInvoiceExtractor()),
  handleCustomer: (inbound, sender, options) =>
    shopAssistantService.handleInbound(inbound, sender, options),
  notify: (input) => adminNotificationService.publish(input),
  pushOrder: (reference) =>
    adminNotificationService.dispatchOrderNotification(reference),
  autoReplyAllowed: (connectorId, connection, senderKey) => {
    if (connection.row.isFake) return true;
    if (connection.row.config.botEnabled === false || !liveAssistantEnabled())
      return false;
    const audience = assistantAudience({
      SHOP_ASSISTANT_ALLOWLIST: process.env.SHOP_ASSISTANT_ALLOWLIST,
      SHOP_ASSISTANT_OPEN_TO_ALL: process.env.SHOP_ASSISTANT_OPEN_TO_ALL,
    });
    // The allow-list holds phone numbers, so outside WhatsApp only the full rollout answers.
    return connectorId === "whatsapp"
      ? assistantAnswers(senderKey, audience)
      : audience.openToAll;
  },
});

export const connectFlows = new ConnectFlows(integrationService);
