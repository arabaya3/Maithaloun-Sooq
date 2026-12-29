import "server-only";

import { randomBytes, timingSafeEqual } from "node:crypto";

import { cookies } from "next/headers";

const COOKIE = "maytha_integrations_oauth";
const PATH = "/admin/api/integrations";

/** A one-time state value tied to this browser, so a callback cannot be forged or replayed. */
export async function issueOAuthState(connectorId: string): Promise<string> {
  const state = `${connectorId}.${randomBytes(32).toString("base64url")}`;
  (await cookies()).set(COOKIE, state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: PATH,
    maxAge: 600,
  });
  return state;
}

/** Returns the connector id the state was issued for, or null. The cookie is used up either way. */
export async function consumeOAuthState(
  given: string | null,
): Promise<string | null> {
  const jar = await cookies();
  const expected = jar.get(COOKIE)?.value;
  jar.delete({ name: COOKIE, path: PATH });
  if (!given || !expected) return null;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return expected.split(".")[0] ?? null;
}
