import type { ShopChannel } from "@/features/shop-assistant/domain/transport";

/**
 * The connector registry («الربط»). Each connector declares what it needs from the server
 * environment, how the owner connects it, and what it can do. Adding a channel means adding an
 * entry here plus its infrastructure adapter; the page, statuses and pipeline follow from it.
 */
export const connectorIds = [
  "whatsapp",
  "instagram",
  "messenger",
  "gmail",
  "email_imap",
] as const;
export type ConnectorId = (typeof connectorIds)[number];

export type ConnectFlow =
  "meta_embedded_signup" | "meta_login" | "google_oauth" | "imap_form";

export type Capability =
  "customer_chat" | "supplier_invoices" | "orders" | "replies";

export interface ConnectorDefinition {
  id: ConnectorId;
  nameAr: string;
  descriptionAr: string;
  /** A lucide-react icon name, resolved by the page. */
  icon: "MessageCircle" | "AtSign" | "MessagesSquare" | "Mail" | "Inbox";
  channel: ShopChannel;
  connectFlow: ConnectFlow;
  /** Server environment variables that must be set before the owner can connect. */
  requiredEnv: readonly string[];
  /** How new messages arrive: a webhook from the platform, or a scheduled mailbox poll. */
  intake: "webhook" | "poll";
  capabilities: readonly Capability[];
}

const META_APP = ["META_APP_ID", "META_APP_SECRET"] as const;

export const connectors: readonly ConnectorDefinition[] = [
  {
    id: "whatsapp",
    nameAr: "واتساب للأعمال",
    descriptionAr:
      "يرد على الزبائن، يسجّل طلباتهم، ويقرأ فواتير الموردين اللي توصل بالصور.",
    icon: "MessageCircle",
    channel: "whatsapp",
    connectFlow: "meta_embedded_signup",
    requiredEnv: [
      ...META_APP,
      "META_WHATSAPP_CONFIG_ID",
      "INTEGRATIONS_VERIFY_TOKEN",
      "INTEGRATIONS_ENCRYPTION_KEY",
    ],
    intake: "webhook",
    capabilities: ["customer_chat", "orders", "supplier_invoices", "replies"],
  },
  {
    id: "instagram",
    nameAr: "رسائل إنستغرام",
    descriptionAr: "يرد على رسائل صفحة إنستغرام ويسجّل الطلبات.",
    icon: "AtSign",
    channel: "instagram",
    connectFlow: "meta_login",
    requiredEnv: [
      ...META_APP,
      "META_MESSAGING_CONFIG_ID",
      "INTEGRATIONS_VERIFY_TOKEN",
      "INTEGRATIONS_ENCRYPTION_KEY",
    ],
    intake: "webhook",
    capabilities: ["customer_chat", "orders", "replies"],
  },
  {
    id: "messenger",
    nameAr: "ماسنجر فيسبوك",
    descriptionAr: "يرد على رسائل صفحة فيسبوك ويسجّل الطلبات.",
    icon: "MessagesSquare",
    channel: "messenger",
    connectFlow: "meta_login",
    requiredEnv: [
      ...META_APP,
      "META_MESSAGING_CONFIG_ID",
      "INTEGRATIONS_VERIFY_TOKEN",
      "INTEGRATIONS_ENCRYPTION_KEY",
    ],
    intake: "webhook",
    capabilities: ["customer_chat", "orders", "supplier_invoices", "replies"],
  },
  {
    id: "gmail",
    nameAr: "Gmail",
    descriptionAr:
      "يقرأ فواتير الموردين المرفقة بالإيميل ويرد على أسئلة الزبائن.",
    icon: "Mail",
    channel: "email",
    connectFlow: "google_oauth",
    requiredEnv: [
      "GOOGLE_CLIENT_ID",
      "GOOGLE_CLIENT_SECRET",
      "INTEGRATIONS_ENCRYPTION_KEY",
      "CRON_SECRET",
    ],
    intake: "poll",
    capabilities: ["supplier_invoices", "customer_chat", "orders", "replies"],
  },
  {
    id: "email_imap",
    nameAr: "بريد آخر (IMAP)",
    descriptionAr:
      "أي بريد آخر بكلمة مرور تطبيق: يقرأ الفواتير المرفقة ويرد على الزبائن.",
    icon: "Inbox",
    channel: "email",
    connectFlow: "imap_form",
    requiredEnv: ["INTEGRATIONS_ENCRYPTION_KEY", "CRON_SECRET"],
    intake: "poll",
    capabilities: ["supplier_invoices", "customer_chat", "orders", "replies"],
  },
];

export function connectorById(id: string): ConnectorDefinition | null {
  return connectors.find((connector) => connector.id === id) ?? null;
}

export type ConnectorStatus = "connected" | "not_connected" | "needs_setup";

export const connectorStatusLabels: Record<ConnectorStatus, string> = {
  connected: "مربوط",
  not_connected: "غير مربوط",
  needs_setup: "يحتاج إعداد",
};

/** Env names this connector still lacks. Fake mode stands in for all of them. */
export function missingEnv(
  connector: ConnectorDefinition,
  environment: Record<string, string | undefined>,
  fakeMode: boolean,
): string[] {
  if (fakeMode) return [];
  return connector.requiredEnv.filter((name) => !environment[name]?.trim());
}

export function connectorStatus(
  connector: ConnectorDefinition,
  environment: Record<string, string | undefined>,
  connection: { status: string } | null,
  fakeMode: boolean,
): ConnectorStatus {
  if (connection?.status === "connected") return "connected";
  return missingEnv(connector, environment, fakeMode).length
    ? "needs_setup"
    : "not_connected";
}
