import { randomBytes } from "node:crypto";

/** Pure helpers for email: address parsing and an RFC 5322 plain-text reply. */

export function parseAddress(
  header: string,
): { address: string; name: string | null } | null {
  const angle = /^\s*(?:"?([^"<]*)"?\s*)?<([^<>\s@]+@[^<>\s@]+)>\s*$/.exec(
    header,
  );
  if (angle) {
    const name = angle[1]?.trim() || null;
    return { address: angle[2]!.toLowerCase(), name };
  }
  const bare = /^\s*([^<>\s@]+@[^<>\s@]+)\s*$/.exec(header);
  return bare ? { address: bare[1]!.toLowerCase(), name: null } : null;
}

/** Senders that must never get an automatic answer (bounces, no-reply robots, lists). */
export function isAutomatedSender(
  address: string,
  headers: Record<string, string> = {},
): boolean {
  if (
    /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|notifications?)@/i.test(
      address,
    )
  ) {
    return true;
  }
  const lower = Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  );
  return Boolean(
    lower["list-id"] ||
    lower["list-unsubscribe"] ||
    (lower["auto-submitted"] && lower["auto-submitted"] !== "no") ||
    /bulk|list|junk/i.test(lower["precedence"] ?? ""),
  );
}

function encodeHeader(value: string): string {
  // Header injection guard: no line breaks ever reach a header.
  const clean = value.replace(/[\r\n]+/g, " ").trim();
  return /^[\x20-\x7e]*$/.test(clean)
    ? clean
    : `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

export function replySubject(subject: string | undefined): string {
  const base = (subject ?? "").trim();
  if (!base) return "MAYTHA MARKET";
  return /^re:/i.test(base) ? base : `Re: ${base}`;
}

/** A UTF-8 plain-text message, base64 encoded so Arabic survives every relay. */
export function buildPlainEmail(input: {
  from: string;
  to: string;
  subject: string;
  text: string;
  inReplyTo?: string;
  domain?: string;
}): string {
  const domain = input.domain ?? input.from.split("@")[1] ?? "maytha.app";
  const body = Buffer.from(input.text, "utf8")
    .toString("base64")
    .replace(/(.{76})/g, "$1\r\n");
  const headers = [
    `From: ${encodeHeader(input.from)}`,
    `To: ${encodeHeader(input.to)}`,
    `Subject: ${encodeHeader(input.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${randomBytes(12).toString("hex")}@${domain}>`,
    ...(input.inReplyTo
      ? [
          `In-Reply-To: ${encodeHeader(input.inReplyTo)}`,
          `References: ${encodeHeader(input.inReplyTo)}`,
        ]
      : []),
    "Auto-Submitted: auto-replied",
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
  ];
  return `${headers.join("\r\n")}\r\n\r\n${body}\r\n`;
}

/** Drops quoted history ("On … wrote:" and "> " lines) so the assistant reads only the new text. */
export function stripQuotedReply(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (const line of lines) {
    if (/^\s*>/.test(line)) continue;
    if (/^On .+wrote:\s*$/i.test(line) || /^في .+كتب:?\s*$/.test(line)) break;
    if (/^-{2,}\s*Original Message\s*-{2,}/i.test(line)) break;
    out.push(line);
  }
  return out.join("\n").trim();
}
