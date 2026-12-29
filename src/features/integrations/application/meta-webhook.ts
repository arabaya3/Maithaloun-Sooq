import "server-only";

import type { ConnectorId } from "../domain/connectors";
import {
  parseMessagingWebhook,
  parseWhatsAppWebhook,
  type NormalizedInbound,
} from "../domain/inbound";
import type { IntegrationService } from "./integration-service";

/**
 * Turns one verified Meta webhook body into stored events. Messages for an account we are not
 * connected to are dropped. Returns the new event ids; redeliveries return nothing.
 */
export async function recordMetaWebhook(
  integrations: IntegrationService,
  body: unknown,
): Promise<string[]> {
  const object = (body as { object?: unknown } | null)?.object;
  let connectorId: ConnectorId | null = null;
  let accountIds: string[] = [];
  let messages: NormalizedInbound[] = [];
  if (object === "whatsapp_business_account") {
    const parsed = parseWhatsAppWebhook(body);
    connectorId = "whatsapp";
    accountIds = parsed.phoneNumberIds;
    messages = parsed.messages;
  } else {
    const parsed = parseMessagingWebhook(body);
    connectorId = parsed.connectorId;
    accountIds = parsed.accountIds;
    messages = parsed.messages;
  }
  if (!connectorId || !messages.length) return [];
  const connection = await integrations.activeForAccount(
    connectorId,
    accountIds,
  );
  if (!connection) return [];
  const ids: string[] = [];
  for (const message of messages) {
    const id = await integrations.record(message);
    if (id) ids.push(id);
  }
  return ids;
}
