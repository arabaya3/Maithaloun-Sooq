import { createHash } from "node:crypto";

import {
  openToken,
  parseVaultKey,
  sealToken,
} from "@/features/social/infrastructure/token-vault";

/**
 * Connector secrets (access and refresh tokens, app passwords) are sealed with AES-256-GCM under
 * INTEGRATIONS_ENCRYPTION_KEY (32 bytes, base64). Fake mode on a development machine may use a
 * fixed local key so the pipeline runs without any setup; a deployed server never can.
 */
export type ConnectorSecrets = Record<string, string>;

export function integrationKey(
  environment: Record<string, string | undefined>,
  fakeMode: boolean,
): Buffer {
  const raw = environment.INTEGRATIONS_ENCRYPTION_KEY?.trim();
  if (!raw && fakeMode) {
    return createHash("sha256")
      .update("maytha-integrations-fake-mode")
      .digest();
  }
  return parseVaultKey(raw);
}

export function sealSecrets(secrets: ConnectorSecrets, key: Buffer): string {
  return sealToken(JSON.stringify(secrets), key);
}

export function openSecrets(sealed: string, key: Buffer): ConnectorSecrets {
  const value: unknown = JSON.parse(openToken(sealed, key));
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}
