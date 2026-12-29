import "server-only";

import { connect as tlsConnect, type TLSSocket } from "node:tls";

import {
  ImapFlow,
  type FetchMessageObject,
  type MessageStructureObject,
} from "imapflow";

import { isAutomatedSender, stripQuotedReply } from "../domain/mail";
import { MAX_TEXT_CHARS, type NormalizedInbound } from "../domain/inbound";
import { ConnectorApiError, MAX_ATTACHMENT_BYTES } from "./http";

/**
 * Any mailbox with IMAP and SMTP over TLS and an app password (Outlook, Yahoo, a hosting provider).
 * The password is the provider's app password, never the account's main password, and it is
 * stored sealed. Only implicit TLS is used (IMAP 993, SMTP 465).
 */
export interface ImapAccount {
  address: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  password: string;
}

const HOST = /^[a-z0-9.-]{3,253}$/i;

export function validImapAccount(account: ImapAccount): boolean {
  return (
    HOST.test(account.imapHost) &&
    HOST.test(account.smtpHost) &&
    Number.isInteger(account.imapPort) &&
    Number.isInteger(account.smtpPort) &&
    !/^(localhost|127\.|10\.|192\.168\.|169\.254\.)/.test(account.imapHost) &&
    !/^(localhost|127\.|10\.|192\.168\.|169\.254\.)/.test(account.smtpHost)
  );
}

function client(account: ImapAccount): ImapFlow {
  return new ImapFlow({
    host: account.imapHost,
    port: account.imapPort,
    secure: true,
    auth: { user: account.address, pass: account.password },
    logger: false,
  });
}

/** Signs in once to prove the app password works; returns the inbox's newest UID. */
export async function verifyImapLogin(account: ImapAccount): Promise<number> {
  const imap = client(account);
  try {
    await imap.connect();
    const status = await imap.status("INBOX", { uidNext: true });
    return Math.max(0, ((status && status.uidNext) || 1) - 1);
  } catch {
    throw new ConnectorApiError("IMAP_LOGIN_FAILED");
  } finally {
    await imap.logout().catch(() => undefined);
  }
}

function walk(
  node: MessageStructureObject,
  visit: (node: MessageStructureObject) => void,
) {
  visit(node);
  for (const child of node.childNodes ?? []) walk(child, visit);
}

async function streamToBuffer(
  stream: AsyncIterable<Buffer | string>,
  maxBytes: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    total += buffer.byteLength;
    if (total > maxBytes) throw new ConnectorApiError("FILE_TOO_LARGE");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

/** New inbox messages with a UID above `afterUid`, oldest first. */
export async function fetchNewImapMessages(
  account: ImapAccount,
  afterUid: number,
  limit = 20,
): Promise<{ messages: NormalizedInbound[]; lastUid: number }> {
  const imap = client(account);
  await imap.connect();
  const lock = await imap.getMailboxLock("INBOX");
  const messages: NormalizedInbound[] = [];
  let lastUid = afterUid;
  try {
    const found: FetchMessageObject[] = [];
    for await (const message of imap.fetch(
      `${afterUid + 1}:*`,
      {
        uid: true,
        envelope: true,
        bodyStructure: true,
        internalDate: true,
        headers: [
          "list-id",
          "list-unsubscribe",
          "auto-submitted",
          "precedence",
        ],
      },
      { uid: true },
    )) {
      // "N:*" always returns the newest message even when it is older than N.
      if (message.uid <= afterUid) continue;
      found.push(message);
      if (found.length >= limit) break;
    }
    for (const message of found) {
      lastUid = Math.max(lastUid, message.uid);
      const sender = message.envelope?.from?.[0];
      const address = sender?.address?.toLowerCase();
      const headerMap = Object.fromEntries(
        (message.headers?.toString("utf8") ?? "")
          .split(/\r?\n/)
          .map((line) => /^([\w-]+):\s*(.*)$/.exec(line))
          .filter((match): match is RegExpExecArray => Boolean(match))
          .map((match) => [match[1]!.toLowerCase(), match[2]!]),
      );
      if (
        !address ||
        address === account.address.toLowerCase() ||
        isAutomatedSender(address, headerMap)
      ) {
        continue;
      }
      let textPart: string | null = null;
      const attachments: NormalizedInbound["attachments"] = [];
      if (message.bodyStructure) {
        walk(message.bodyStructure, (node) => {
          const filename =
            node.dispositionParameters?.filename ?? node.parameters?.name;
          if (filename && node.part) {
            if ((node.size ?? 0) <= MAX_ATTACHMENT_BYTES) {
              attachments.push({
                ref: `${message.uid}:${node.part}`,
                mimeType: node.type.toLowerCase(),
                filename: filename.slice(0, 200),
                sizeBytes: node.size,
              });
            }
          } else if (!textPart && node.type.toLowerCase() === "text/plain") {
            textPart = node.part ?? "1";
          }
        });
      }
      let text = "";
      if (textPart) {
        const download = await imap.download(String(message.uid), textPart, {
          uid: true,
          maxBytes: 200_000,
        });
        if (download.content) {
          text = (await streamToBuffer(download.content, 200_000)).toString(
            "utf8",
          );
        }
      }
      messages.push({
        connectorId: "email_imap",
        externalId: `${account.address}:${message.uid}`,
        senderKey: address,
        senderLabel: sender?.name?.slice(0, 120),
        subject: message.envelope?.subject?.slice(0, 300),
        text: stripQuotedReply(text).slice(0, MAX_TEXT_CHARS),
        attachments,
        receivedAt: message.internalDate
          ? new Date(message.internalDate)
          : new Date(),
        replyRef: { messageId: message.envelope?.messageId },
      });
    }
  } finally {
    lock.release();
    await imap.logout().catch(() => undefined);
  }
  return { messages, lastUid };
}

export async function downloadImapAttachment(
  account: ImapAccount,
  ref: string,
): Promise<Buffer> {
  const [uid, part] = ref.split(":");
  if (!uid || !part || !/^\d+$/.test(uid) || !/^[\d.]+$/.test(part)) {
    throw new ConnectorApiError("ATTACHMENT_REF_INVALID");
  }
  const imap = client(account);
  await imap.connect();
  const lock = await imap.getMailboxLock("INBOX");
  try {
    const download = await imap.download(uid, part, {
      uid: true,
      maxBytes: MAX_ATTACHMENT_BYTES,
    });
    if (!download.content) throw new ConnectorApiError("ATTACHMENT_NOT_FOUND");
    return await streamToBuffer(download.content, MAX_ATTACHMENT_BYTES);
  } finally {
    lock.release();
    await imap.logout().catch(() => undefined);
  }
}

/**
 * A minimal SMTP client over implicit TLS (port 465) with AUTH LOGIN, enough to send one plain
 * reply. It avoids a second mail dependency; every server reply is checked for its status code.
 */
export async function sendSmtp(
  account: ImapAccount,
  to: string,
  raw: string,
): Promise<void> {
  const socket: TLSSocket = tlsConnect({
    host: account.smtpHost,
    port: account.smtpPort,
    servername: account.smtpHost,
  });
  socket.setTimeout(20_000, () => socket.destroy(new Error("SMTP_TIMEOUT")));
  let buffer = "";
  const waiters: Array<(line: string) => void> = [];
  socket.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    // A reply ends with a line "NNN text" (a space, not a dash, after the code).
    for (;;) {
      const match = /(^|\r\n)(\d{3}) [^\r\n]*\r\n/.exec(buffer);
      if (!match) break;
      const end = match.index + match[0].length;
      const code = match[2]!;
      buffer = buffer.slice(end);
      waiters.shift()?.(code);
    }
  });
  const failed = new Promise<never>((_, reject) => {
    socket.once("error", () => reject(new ConnectorApiError("SMTP_FAILED")));
  });
  const reply = () =>
    Promise.race([
      new Promise<string>((resolve) => waiters.push(resolve)),
      failed,
    ]);
  const command = async (line: string, expected: RegExp) => {
    const next = reply();
    socket.write(`${line}\r\n`);
    const code = await next;
    if (!expected.test(code)) throw new ConnectorApiError("SMTP_REJECTED");
  };
  try {
    if (!/^220$/.test(await reply()))
      throw new ConnectorApiError("SMTP_REJECTED");
    await command("EHLO maytha.app", /^250$/);
    await command("AUTH LOGIN", /^334$/);
    await command(Buffer.from(account.address).toString("base64"), /^334$/);
    await command(Buffer.from(account.password).toString("base64"), /^235$/);
    await command(`MAIL FROM:<${account.address}>`, /^250$/);
    await command(`RCPT TO:<${to.replace(/[<>\r\n]/g, "")}>`, /^25[01]$/);
    await command("DATA", /^354$/);
    // Dot-stuffing: a line that starts with "." gets a second one.
    const data = raw.replace(/\r?\n/g, "\r\n").replace(/^\./gm, "..");
    await command(`${data}\r\n.`, /^250$/);
    await command("QUIT", /^221$/).catch(() => undefined);
  } finally {
    socket.end();
  }
}
