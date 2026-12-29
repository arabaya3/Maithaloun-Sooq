import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import {
  AtSign,
  Inbox,
  Mail,
  MessageCircle,
  MessagesSquare,
} from "lucide-react";

import { requireAdminSession } from "@/features/admin/auth/admin-session";
import { AdminDisclosure } from "@/features/admin/ui/admin-disclosure";
import {
  connectFakeAction,
  connectImapAction,
  disconnectAction,
  simulateInboundAction,
} from "@/features/integrations/application/integration-actions";
import type { ConnectorView } from "@/features/integrations/application/integration-service";
import { integrationService } from "@/features/integrations/application/integrations-instance";
import { connectorStatusLabels } from "@/features/integrations/domain/connectors";
import { WhatsAppSignupButton } from "@/features/integrations/ui/whatsapp-signup-button";
import { DEFAULT_GRAPH_VERSION } from "@/features/social/infrastructure/meta-graph-client";

import "@/features/integrations/ui/integrations.css";

export const metadata: Metadata = { title: "الربط" };

const icons = { MessageCircle, AtSign, MessagesSquare, Mail, Inbox };

const RESULTS: Record<string, { tone: "success" | "error"; text: string }> = {
  connected: { tone: "success", text: "تم الربط." },
  disconnected: { tone: "success", text: "تم فصل الحساب وحذف مفاتيحه." },
  failed: { tone: "error", text: "ما زبط الربط. جرّبي مرة ثانية." },
  cancelled: { tone: "error", text: "أُلغي الربط قبل ما يكتمل." },
  state: { tone: "error", text: "انتهت مهلة الربط. اضغطي «اربط» من جديد." },
  no_page: { tone: "error", text: "اختاري صفحة فيسبوك واحدة عند الربط." },
  no_instagram: {
    tone: "error",
    text: "الصفحة ما إلها حساب إنستغرام أعمال مربوط.",
  },
  imap_login: {
    tone: "error",
    text: "البريد رفض الدخول. تأكدي من كلمة مرور التطبيق والعنوان.",
  },
  not_connected: { tone: "error", text: "اربطي القناة التجريبية أولاً." },
  file_too_large: {
    tone: "error",
    text: "ملف التجربة لازم يكون أقل من 900 كيلوبايت.",
  },
  simulated_done: {
    tone: "success",
    text: "وصلت الرسالة التجريبية وتمت معالجتها.",
  },
  simulated_ignored: {
    tone: "success",
    text: "وصلت الرسالة التجريبية، وما احتاجت أي إجراء.",
  },
};

function ConnectControl({
  view,
  fake,
}: {
  view: ConnectorView;
  fake: boolean;
}) {
  const { connector } = view;
  if (view.status === "connected") {
    return (
      <form action={disconnectAction}>
        <input type="hidden" name="connector" value={connector.id} />
        <button type="submit" className="admin-btn admin-btn-secondary">
          افصل
        </button>
      </form>
    );
  }
  if (view.status === "needs_setup") return null;
  if (fake) {
    return (
      <form action={connectFakeAction}>
        <input type="hidden" name="connector" value={connector.id} />
        <button type="submit" className="admin-btn admin-btn-primary">
          اربط (تجريبي)
        </button>
      </form>
    );
  }
  switch (connector.connectFlow) {
    case "meta_embedded_signup":
      return (
        <WhatsAppSignupButton
          appId={process.env.META_APP_ID ?? ""}
          configId={process.env.META_WHATSAPP_CONFIG_ID ?? ""}
          graphVersion={
            process.env.META_GRAPH_VERSION?.trim() || DEFAULT_GRAPH_VERSION
          }
          coexistence={process.env.META_WHATSAPP_COEXISTENCE === "1"}
        />
      );
    case "meta_login":
      // A plain GET form: the server answers with a redirect to Facebook's own sign-in page.
      return (
        <form action="/admin/api/integrations/meta/connect" method="get">
          <input type="hidden" name="connector" value={connector.id} />
          <button type="submit" className="admin-btn admin-btn-primary">
            اربط
          </button>
        </form>
      );
    case "google_oauth":
      return (
        <form action="/admin/api/integrations/google/connect" method="get">
          <button type="submit" className="admin-btn admin-btn-primary">
            اربط
          </button>
        </form>
      );
    case "imap_form":
      return null;
  }
}

export default async function IntegrationsPage({
  searchParams,
}: {
  searchParams: Promise<{ result?: string }>;
}) {
  await connection();
  const actor = await requireAdminSession();
  if (actor.role !== "owner") redirect("/admin");
  const params = await searchParams;
  const views = await integrationService.list(actor);
  const fake = integrationService.fakeMode();
  const result = params.result ? RESULTS[params.result] : undefined;
  const imap = views.find((view) => view.connector.id === "email_imap");
  const fakeConnected = views.filter(
    (view) => view.isFake && view.status === "connected",
  );

  return (
    <main className="admin-page">
      <header className="admin-page-header">
        <div>
          <h1>الربط</h1>
          <p className="admin-lede">
            اربطي واتساب وإنستغرام وماسنجر والبريد بكبسة. الرسائل بتوصل على
            «الرسائل»، وفواتير الموردين بتستناكِ للمراجعة قبل ما تدخل المخزون.
          </p>
        </div>
      </header>

      {result ? (
        <p
          className="admin-media-message"
          data-tone={result.tone}
          role="status"
        >
          {result.text}
        </p>
      ) : null}

      {fake ? (
        <p className="admin-media-message" role="note">
          وضع التجربة شغّال: الربط وهمي، والردود ما بتطلع لأي حد.
        </p>
      ) : null}

      <ul className="admin-integrations">
        {views.map((view) => {
          const Icon = icons[view.connector.icon];
          return (
            <li key={view.connector.id} className="admin-integration">
              <Icon aria-hidden="true" />
              <div>
                <h2>{view.connector.nameAr}</h2>
                <p>{view.connector.descriptionAr}</p>
                <p
                  className="admin-integration-status"
                  data-status={view.status}
                >
                  {connectorStatusLabels[view.status]}
                  {view.accountLabel ? ` · ${view.accountLabel}` : ""}
                  {view.lastError ? " · آخر محاولة ما زبطت" : ""}
                </p>
              </div>
              <div className="admin-integration-actions">
                <ConnectControl view={view} fake={fake} />
              </div>
              {view.status === "needs_setup" ? (
                <p className="admin-integration-missing">
                  ناقص على السيرفر:{" "}
                  <span dir="ltr">{view.missingEnv.join(", ")}</span>. الخطوات
                  في دليل الإعداد.
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>

      {imap && imap.status === "not_connected" && !fake ? (
        <AdminDisclosure title="ربط بريد آخر (IMAP)">
          <form action={connectImapAction} className="admin-form">
            <p className="admin-muted">
              استعملي «كلمة مرور تطبيق» من إعدادات البريد، مش كلمة المرور
              العادية.
            </p>
            <label>
              <span>عنوان البريد</span>
              <input
                name="address"
                type="email"
                required
                autoComplete="off"
                dir="ltr"
              />
            </label>
            <label>
              <span>خادم IMAP</span>
              <input
                name="imapHost"
                required
                placeholder="imap.example.com"
                dir="ltr"
              />
            </label>
            <label>
              <span>منفذ IMAP</span>
              <input
                name="imapPort"
                inputMode="numeric"
                defaultValue="993"
                dir="ltr"
              />
            </label>
            <label>
              <span>خادم SMTP</span>
              <input
                name="smtpHost"
                required
                placeholder="smtp.example.com"
                dir="ltr"
              />
            </label>
            <label>
              <span>منفذ SMTP</span>
              <input
                name="smtpPort"
                inputMode="numeric"
                defaultValue="465"
                dir="ltr"
              />
            </label>
            <label>
              <span>كلمة مرور التطبيق</span>
              <input
                name="password"
                type="password"
                required
                autoComplete="new-password"
              />
            </label>
            <button type="submit" className="admin-btn admin-btn-primary">
              اربط البريد
            </button>
          </form>
        </AdminDisclosure>
      ) : null}

      {fake && fakeConnected.length ? (
        <AdminDisclosure title="جرّبي رسالة واصلة" defaultOpen>
          <form action={simulateInboundAction} className="admin-form">
            <label>
              <span>القناة</span>
              <select
                name="connector"
                defaultValue={fakeConnected[0]!.connector.id}
              >
                {fakeConnected.map((view) => (
                  <option key={view.connector.id} value={view.connector.id}>
                    {view.connector.nameAr}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>نص الرسالة (أو عنوان الإيميل بالسطر الأول)</span>
              <textarea
                name="text"
                rows={3}
                maxLength={1000}
                placeholder="بدي 2 جل غسيل"
              />
            </label>
            <label>
              <span>المرسل (للبريد: عنوان إيميل)</span>
              <input
                name="sender"
                maxLength={120}
                dir="ltr"
                autoComplete="off"
              />
            </label>
            <label>
              <span>صورة أو PDF فاتورة، أقل من 900 كيلوبايت (اختياري)</span>
              <input
                name="file"
                type="file"
                accept="image/jpeg,image/png,image/webp,application/pdf"
              />
            </label>
            <button type="submit" className="admin-btn admin-btn-primary">
              أرسل الرسالة التجريبية
            </button>
          </form>
        </AdminDisclosure>
      ) : null}

      <p>
        <Link href="/admin/messages">افتحي الرسائل</Link>
      </p>
    </main>
  );
}
