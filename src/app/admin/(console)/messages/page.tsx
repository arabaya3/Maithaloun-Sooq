import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";

import { requireAdminSession } from "@/features/admin/auth/admin-session";
import {
  inboxReplyAction,
  setBotPausedAction,
} from "@/features/integrations/application/integration-actions";
import { integrationService } from "@/features/integrations/application/integrations-instance";
import { connectorById } from "@/features/integrations/domain/connectors";
import {
  channelNamesAr,
  channelOf,
  type Conversation,
} from "@/features/shop-assistant/application/shop-assistant-service";
import { shopAssistantService } from "@/features/shop-assistant/application/shop-assistant-instance";

import "@/features/integrations/ui/integrations.css";

export const metadata: Metadata = { title: "الرسائل" };

const NOTICES: Record<string, string> = {
  empty: "اكتبي رسالة أولاً.",
  "not-connected":
    "هاي القناة مش مربوطة، فما بنقدر نبعت الرد من هون. اربطيها من «الربط».",
};

const time = new Intl.DateTimeFormat("ar-PS", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "Asia/Hebron",
});

function contactName(row: Conversation): string {
  if (row.isTest) return `تجربة ${channelNamesAr[channelOf(row)]}`;
  return (
    row.customerName ||
    row.contactLabel ||
    row.customerE164 ||
    row.channelUserId ||
    "زبون"
  );
}

export default async function MessagesPage({
  searchParams,
}: {
  searchParams: Promise<{ c?: string; notice?: string }>;
}) {
  await connection();
  const actor = await requireAdminSession();
  if (actor.role !== "owner") redirect("/admin");
  const params = await searchParams;
  const [conversations, invoices] = await Promise.all([
    shopAssistantService.conversations(100),
    integrationService.invoiceEvents(actor, 10),
  ]);
  const selected = params.c
    ? ((await shopAssistantService.conversation(params.c)) ?? null)
    : null;
  const messages = selected
    ? await shopAssistantService.messages(selected.id)
    : [];

  return (
    <main className="admin-page">
      <header className="admin-page-header">
        <div>
          <h1>الرسائل</h1>
          <p className="admin-lede">
            كل محادثات واتساب وإنستغرام وماسنجر والبريد بمكان واحد. أوقفي
            المساعد لأي محادثة لتردّي بنفسك.
          </p>
        </div>
      </header>

      {params.notice && NOTICES[params.notice] ? (
        <p className="admin-media-message" data-tone="error" role="alert">
          {NOTICES[params.notice]}
        </p>
      ) : null}

      {invoices.length ? (
        <section className="admin-panel" aria-labelledby="invoices-title">
          <h2 id="invoices-title">فواتير موردين وصلت</h2>
          <ul className="admin-wa-conversations">
            {invoices.map((row) => (
              <li key={row.id}>
                {row.extractionJobId ? (
                  <Link href={`/admin/inventory/review/${row.extractionJobId}`}>
                    راجعي الفاتورة
                  </Link>
                ) : (
                  <span>ما انقرأت، ارفعيها يدوياً</span>
                )}
                <span className="admin-inbox-channel">
                  {connectorById(row.connectorId)?.nameAr ?? row.connectorId} ·{" "}
                  <span dir="ltr">{row.senderKey}</span> ·{" "}
                  {time.format(row.receivedAt)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="admin-panel" aria-labelledby="conversations-title">
        <h2 id="conversations-title">المحادثات</h2>
        {conversations.length ? (
          <ul className="admin-wa-conversations">
            {conversations.map((row) => (
              <li key={row.id}>
                <Link href={`/admin/messages?c=${row.id}`}>
                  <span dir="auto">{contactName(row)}</span>
                </Link>
                <span className="admin-inbox-channel">
                  {channelNamesAr[channelOf(row)]}
                  {row.humanRequestedAt
                    ? " · طلب الرد منك"
                    : row.botPaused
                      ? " · المساعد موقوف"
                      : ""}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="admin-muted">لا توجد محادثات بعد.</p>
        )}
      </section>

      {selected ? (
        <section className="admin-panel" aria-labelledby="thread-title">
          <h2 id="thread-title" dir="auto">
            {contactName(selected)} · {channelNamesAr[channelOf(selected)]}
          </h2>
          <form action={setBotPausedAction}>
            <input type="hidden" name="conversationId" value={selected.id} />
            <input
              type="hidden"
              name="paused"
              value={selected.botPaused ? "false" : "true"}
            />
            <button type="submit" className="admin-btn">
              {selected.botPaused
                ? "شغّلي المساعد لهاي المحادثة"
                : "أوقفي المساعد وردّي بنفسك"}
            </button>
          </form>
          <ol className="admin-wa-thread">
            {messages.map((message) => (
              <li key={message.id} data-author={message.author}>
                <p dir="auto">{message.body}</p>
                <small>
                  {message.author === "customer"
                    ? "الزبون"
                    : message.author === "owner"
                      ? "أنتِ"
                      : "المساعد"}{" "}
                  · {time.format(message.createdAt)}
                  {message.deliveryStatus === "failed" ? " · لم يُرسل" : ""}
                </small>
              </li>
            ))}
          </ol>
          <form action={inboxReplyAction} className="admin-form">
            <input type="hidden" name="conversationId" value={selected.id} />
            <label>
              <span>ردّك</span>
              <textarea name="text" rows={3} maxLength={1000} />
            </label>
            <button type="submit" className="admin-btn admin-btn-primary">
              أرسلي الرد
            </button>
          </form>
        </section>
      ) : null}
    </main>
  );
}
