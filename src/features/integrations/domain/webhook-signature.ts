import { createHmac, timingSafeEqual } from "node:crypto";

/** Meta signs every webhook body with the app secret: X-Hub-Signature-256: sha256=<hex>. */
export function validMetaSignature(
  rawBody: string,
  header: string | null,
  appSecret: string,
): boolean {
  if (!header?.startsWith("sha256=") || !appSecret) return false;
  const expected = Buffer.from(
    createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex"),
  );
  const given = Buffer.from(header.slice(7));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function sameSecret(
  given: string | null | undefined,
  expected: string,
): boolean {
  if (!given || !expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The GET handshake: echo the challenge only for our own verify token. */
export function verifyChallenge(
  params: URLSearchParams,
  verifyToken: string | undefined,
): string | null {
  if (
    !verifyToken ||
    params.get("hub.mode") !== "subscribe" ||
    !sameSecret(params.get("hub.verify_token"), verifyToken)
  ) {
    return null;
  }
  return params.get("hub.challenge") ?? "";
}
