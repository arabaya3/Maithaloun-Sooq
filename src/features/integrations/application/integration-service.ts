import "server-only";

import { and, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

import {
  assertOwnerActor,
  type AdminActor,
} from "@/features/admin/domain/admin-actor";
import * as schema from "@/server/db/schema";

import {
  connectorById,
  connectors,
  connectorStatus,
  missingEnv,
  type ConnectorDefinition,
  type ConnectorId,
  type ConnectorStatus,
} from "../domain/connectors";
import type { NormalizedInbound } from "../domain/inbound";
import {
  integrationKey,
  openSecrets,
  sealSecrets,
  type ConnectorSecrets,
} from "../infrastructure/secret-box";

type Database = PostgresJsDatabase<typeof schema>;
export type ConnectionRow = typeof schema.integrationConnections.$inferSelect;
export type EventRow = typeof schema.integrationEvents.$inferSelect;

export interface ConnectorView {
  connector: ConnectorDefinition;
  status: ConnectorStatus;
  missingEnv: string[];
  accountLabel: string | null;
  connectedAt: Date | null;
  lastSyncAt: Date | null;
  lastError: string | null;
  isFake: boolean;
}

export interface ActiveConnection {
  row: ConnectionRow;
  secrets: ConnectorSecrets;
}

export class IntegrationError extends Error {
  constructor(
    readonly code:
      "unknown_connector" | "needs_setup" | "not_connected" | "connect_failed",
  ) {
    super(code);
    this.name = "IntegrationError";
  }
}

export const MAX_EVENT_ATTEMPTS = 5;

export class IntegrationService {
  constructor(
    private readonly database: Database,
    private readonly environment: () => Record<string, string | undefined>,
    readonly fakeMode: () => boolean,
  ) {}

  private key(): Buffer {
    return integrationKey(this.environment(), this.fakeMode());
  }

  async list(actor: AdminActor): Promise<ConnectorView[]> {
    assertOwnerActor(actor);
    const rows = await this.database
      .select()
      .from(schema.integrationConnections);
    const env = this.environment();
    const fake = this.fakeMode();
    return connectors.map((connector) => {
      const row =
        rows.find((item) => item.connectorId === connector.id) ?? null;
      const connected = row?.status === "connected" ? row : null;
      return {
        connector,
        status: connectorStatus(connector, env, connected, fake),
        missingEnv: missingEnv(connector, env, fake),
        accountLabel: connected?.accountLabel ?? null,
        connectedAt: connected?.connectedAt ?? null,
        lastSyncAt: connected?.lastSyncAt ?? null,
        lastError: connected?.lastError ?? null,
        isFake: connected?.isFake ?? false,
      };
    });
  }

  /** Throws unless the server has what this connector needs (or fake mode stands in). */
  assertReady(connectorId: string): ConnectorDefinition {
    const connector = connectorById(connectorId);
    if (!connector) throw new IntegrationError("unknown_connector");
    if (missingEnv(connector, this.environment(), this.fakeMode()).length) {
      throw new IntegrationError("needs_setup");
    }
    return connector;
  }

  async connect(
    actor: AdminActor,
    connectorId: ConnectorId,
    input: {
      accountLabel: string;
      externalAccountId: string;
      secrets: ConnectorSecrets;
      config?: Record<string, string | number | boolean | null>;
      isFake?: boolean;
    },
  ): Promise<void> {
    assertOwnerActor(actor);
    this.assertReady(connectorId);
    const now = new Date();
    const values = {
      status: "connected" as const,
      accountLabel: input.accountLabel.slice(0, 160),
      externalAccountId: input.externalAccountId.slice(0, 160),
      secretsSealed: sealSecrets(input.secrets, this.key()),
      config: input.config ?? {},
      isFake: input.isFake ?? false,
      connectedBy: actor.id,
      connectedAt: now,
      lastError: null,
      updatedAt: now,
    };
    await this.database.transaction(async (transaction) => {
      await transaction
        .insert(schema.integrationConnections)
        .values({ connectorId, ...values })
        .onConflictDoUpdate({
          target: schema.integrationConnections.connectorId,
          set: values,
        });
      // The audit trail names the account, never a token.
      await transaction.insert(schema.adminAuditEvents).values({
        adminUserId: actor.id,
        actionType: "integration_connect",
        entityType: "integration",
        entityId: connectorId,
        beforeState: null,
        afterState: {
          account: values.accountLabel,
          fake: values.isFake,
        },
      });
    });
  }

  async disconnect(actor: AdminActor, connectorId: string): Promise<void> {
    assertOwnerActor(actor);
    const connector = connectorById(connectorId);
    if (!connector) throw new IntegrationError("unknown_connector");
    await this.database.transaction(async (transaction) => {
      const [before] = await transaction
        .update(schema.integrationConnections)
        .set({
          status: "disconnected",
          // The tokens are deleted, not only hidden: reconnecting asks the platform again.
          secretsSealed: null,
          updatedAt: new Date(),
        })
        .where(eq(schema.integrationConnections.connectorId, connector.id))
        .returning({
          accountLabel: schema.integrationConnections.accountLabel,
        });
      if (!before) return;
      await transaction.insert(schema.adminAuditEvents).values({
        adminUserId: actor.id,
        actionType: "integration_disconnect",
        entityType: "integration",
        entityId: connector.id,
        beforeState: { account: before.accountLabel },
        afterState: null,
      });
    });
  }

  async active(connectorId: ConnectorId): Promise<ActiveConnection | null> {
    const [row] = await this.database
      .select()
      .from(schema.integrationConnections)
      .where(
        and(
          eq(schema.integrationConnections.connectorId, connectorId),
          eq(schema.integrationConnections.status, "connected"),
        ),
      )
      .limit(1);
    if (!row?.secretsSealed) return null;
    return { row, secrets: openSecrets(row.secretsSealed, this.key()) };
  }

  /** The connection a webhook belongs to: its account id must match the connected account. */
  async activeForAccount(
    connectorId: ConnectorId,
    accountIds: readonly string[],
  ): Promise<ActiveConnection | null> {
    const connection = await this.active(connectorId);
    if (!connection) return null;
    return accountIds.includes(connection.row.externalAccountId ?? "")
      ? connection
      : null;
  }

  async updateConfig(
    connectorId: ConnectorId,
    patch: Record<string, string | number | boolean | null>,
  ): Promise<void> {
    await this.database
      .update(schema.integrationConnections)
      .set({
        config: sql`${schema.integrationConnections.config} || ${JSON.stringify(patch)}::jsonb`,
        lastSyncAt: new Date(),
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(schema.integrationConnections.connectorId, connectorId));
  }

  async markError(connectorId: ConnectorId, code: string): Promise<void> {
    await this.database
      .update(schema.integrationConnections)
      .set({ lastError: code.slice(0, 80), updatedAt: new Date() })
      .where(eq(schema.integrationConnections.connectorId, connectorId));
  }

  /**
   * Stores an inbound message once. A redelivery returns null, so it is never processed twice.
   * Inline bytes (fake mode only) travel in the payload until the message is processed.
   */
  async record(
    message: NormalizedInbound,
    inline: Record<string, string> = {},
  ): Promise<string | null> {
    const [row] = await this.database
      .insert(schema.integrationEvents)
      .values({
        connectorId: message.connectorId,
        externalId: message.externalId.slice(0, 200),
        senderKey: message.senderKey.slice(0, 320),
        payload: {
          text: message.text,
          subject: message.subject ?? null,
          senderLabel: message.senderLabel ?? null,
          attachments: message.attachments,
          replyRef: message.replyRef ?? null,
          ...(Object.keys(inline).length ? { inline } : {}),
        },
        receivedAt: message.receivedAt,
      })
      .onConflictDoNothing()
      .returning({ id: schema.integrationEvents.id });
    return row?.id ?? null;
  }

  /** Takes an event for processing; two workers can never hold the same one. */
  async claim(eventId: string): Promise<EventRow | null> {
    const [row] = await this.database
      .update(schema.integrationEvents)
      .set({
        status: "processing",
        attempts: sql`${schema.integrationEvents.attempts} + 1`,
      })
      .where(
        and(
          eq(schema.integrationEvents.id, eventId),
          inArray(schema.integrationEvents.status, ["received", "failed"]),
          lt(schema.integrationEvents.attempts, MAX_EVENT_ATTEMPTS),
        ),
      )
      .returning();
    return row ?? null;
  }

  async finish(
    eventId: string,
    result: {
      status: "done" | "failed" | "ignored";
      kind?: string | null;
      kindSource?: "rule" | "ai" | null;
      extractionJobId?: string | null;
      conversationId?: string | null;
      orderId?: string | null;
      error?: string | null;
      /** Only what later replies need; message text and files are dropped. */
      keepPayload?: Record<string, unknown>;
    },
  ): Promise<void> {
    await this.database
      .update(schema.integrationEvents)
      .set({
        status: result.status,
        ...(result.kind !== undefined ? { kind: result.kind } : {}),
        ...(result.kindSource !== undefined
          ? { kindSource: result.kindSource }
          : {}),
        ...(result.extractionJobId
          ? { extractionJobId: result.extractionJobId }
          : {}),
        ...(result.conversationId
          ? { conversationId: result.conversationId }
          : {}),
        ...(result.orderId ? { orderId: result.orderId } : {}),
        error: result.error?.slice(0, 80) ?? null,
        ...(result.status === "failed"
          ? {}
          : { payload: result.keepPayload ?? {} }),
        processedAt: new Date(),
      })
      .where(eq(schema.integrationEvents.id, eventId));
  }

  /** Events a webhook stored but whose background step never finished, for the cron to retry. */
  async pending(limit = 20): Promise<string[]> {
    const rows = await this.database
      .select({ id: schema.integrationEvents.id })
      .from(schema.integrationEvents)
      .where(
        and(
          or(
            eq(schema.integrationEvents.status, "received"),
            eq(schema.integrationEvents.status, "failed"),
            // A worker that died mid-way leaves "processing" behind.
            and(
              eq(schema.integrationEvents.status, "processing"),
              lt(
                schema.integrationEvents.createdAt,
                new Date(Date.now() - 10 * 60_000),
              ),
            ),
          ),
          lt(schema.integrationEvents.attempts, MAX_EVENT_ATTEMPTS),
          lt(schema.integrationEvents.createdAt, new Date(Date.now() - 60_000)),
        ),
      )
      .orderBy(schema.integrationEvents.receivedAt)
      .limit(limit);
    // Stuck "processing" rows become claimable again.
    if (rows.length) {
      await this.database
        .update(schema.integrationEvents)
        .set({ status: "failed" })
        .where(
          and(
            inArray(
              schema.integrationEvents.id,
              rows.map((row) => row.id),
            ),
            eq(schema.integrationEvents.status, "processing"),
          ),
        );
    }
    return rows.map((row) => row.id);
  }

  /** A sender who sent an invoice before is a known supplier for this channel. */
  async sentInvoiceBefore(
    connectorId: string,
    senderKey: string,
  ): Promise<boolean> {
    const [row] = await this.database
      .select({ id: schema.integrationEvents.id })
      .from(schema.integrationEvents)
      .where(
        and(
          eq(schema.integrationEvents.connectorId, connectorId),
          eq(schema.integrationEvents.senderKey, senderKey),
          eq(schema.integrationEvents.kind, "invoice"),
          eq(schema.integrationEvents.status, "done"),
        ),
      )
      .limit(1);
    return Boolean(row);
  }

  /** The subject and Message-ID of the customer's latest email, for a threaded reply. */
  async lastEmailThread(connectorId: string, senderKey: string) {
    const [row] = await this.database
      .select({ payload: schema.integrationEvents.payload })
      .from(schema.integrationEvents)
      .where(
        and(
          eq(schema.integrationEvents.connectorId, connectorId),
          eq(schema.integrationEvents.senderKey, senderKey),
        ),
      )
      .orderBy(desc(schema.integrationEvents.receivedAt))
      .limit(1);
    const payload = (row?.payload ?? {}) as {
      subject?: string | null;
      replyRef?: { messageId?: string; threadId?: string } | null;
    };
    return {
      subject: payload.subject ?? undefined,
      messageId: payload.replyRef?.messageId,
      threadId: payload.replyRef?.threadId,
    };
  }

  async invoiceEvents(actor: AdminActor, limit = 20) {
    assertOwnerActor(actor);
    return this.database
      .select({
        id: schema.integrationEvents.id,
        connectorId: schema.integrationEvents.connectorId,
        senderKey: schema.integrationEvents.senderKey,
        status: schema.integrationEvents.status,
        extractionJobId: schema.integrationEvents.extractionJobId,
        error: schema.integrationEvents.error,
        receivedAt: schema.integrationEvents.receivedAt,
      })
      .from(schema.integrationEvents)
      .where(eq(schema.integrationEvents.kind, "invoice"))
      .orderBy(desc(schema.integrationEvents.receivedAt))
      .limit(limit);
  }
}
