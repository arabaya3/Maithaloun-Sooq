import { CheckCircle2 } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";

import { getCustomerSession } from "@/features/accounts/application/customer-session";
import { customerAccountsEnabled } from "@/features/accounts/domain/account-config";
import {
  orderService,
  storeContactService,
} from "@/features/orders/application/order-service-instance";
import { BrandSymbol } from "@/features/storefront/components/brand-logo";
import { WhatsAppHandoff } from "@/features/orders/components/whatsapp-handoff";
import {
  whatsAppLinks,
  whatsAppOrderMessage,
} from "@/features/orders/domain/whatsapp-order";
import { Link } from "@/i18n/link";
import { getLocale, getMessages } from "@/i18n/server";
import { formatIls } from "@/shared/lib/format-currency";

export async function generateMetadata(): Promise<Metadata> {
  const m = await getMessages();
  return {
    title: m.meta.confirmationTitle,
    robots: { index: false, follow: false, nocache: true },
  };
}

export default async function OrderConfirmationPage({
  params,
  searchParams,
}: {
  params: Promise<{ reference: string }>;
  searchParams: Promise<{ handoff?: string | string[] }>;
}) {
  await connection();
  const reference = (await params).reference;
  const [confirmation, details, locale] = await Promise.all([
    orderService.getConfirmation(reference),
    orderService.getConfirmationLines(reference),
    getLocale(),
  ]);
  if (!confirmation || !details) notFound();
  const m = (await getMessages()).orders;
  const awaitingWhatsApp = confirmation.status === "awaiting_whatsapp";
  const storeNumber = awaitingWhatsApp
    ? await storeContactService.whatsAppNumber()
    : null;
  // The store reads this message, so it stays Arabic in every language.
  const message = whatsAppOrderMessage({
    publicReference: confirmation.publicReference,
    fulfillmentMethod: confirmation.fulfillmentMethod,
    lines: details.lines,
    itemsSubtotalAgorot: confirmation.itemsSubtotalAgorot,
    deliveryFeeAgorot: confirmation.deliveryFeeAgorot,
    finalTotalAgorot: confirmation.finalTotalAgorot,
  });
  const links = storeNumber ? whatsAppLinks(storeNumber, message) : null;
  const suggestAccount =
    customerAccountsEnabled() && !(await getCustomerSession());

  return (
    <main className="page-shell order-confirmation-page">
      <section aria-labelledby="confirmation-title">
        <BrandSymbol className="confirmation-brand-symbol" />
        <CheckCircle2 aria-hidden="true" />
        <h1 id="confirmation-title">
          {awaitingWhatsApp ? m.lastStepWhatsApp : m.received}
        </h1>
        <div className="order-reference">
          <span>{m.reference}</span>
          <strong>
            <bdi dir="ltr">{confirmation.publicReference}</bdi>
          </strong>
        </div>
        {links ? (
          <WhatsAppHandoff
            message={message}
            appHref={links.app}
            webHref={links.web}
            autoOpen={(await searchParams).handoff === "1"}
          />
        ) : awaitingWhatsApp ? (
          <p role="note">{m.savedNoWhatsApp}</p>
        ) : null}
        <details>
          <summary>{m.orderLines}</summary>
          <ul className="order-confirmation-lines" aria-label={m.orderLines}>
            {details.lines.map((line, index) => (
              <li key={index}>
                <span>
                  <strong>
                    <bdi dir="auto">{line.name}</bdi>
                  </strong>
                  {line.options ? <small>{line.options}</small> : null}
                  {line.unit ? <small>{line.unit}</small> : null}
                </span>
                <span>× {line.quantity}</span>
                <bdi dir="ltr">{formatIls(line.lineSubtotalAgorot)}</bdi>
              </li>
            ))}
          </ul>
          <dl>
            <div>
              <dt>{m.subtotal}</dt>
              <dd>
                <bdi dir="ltr">
                  {formatIls(confirmation.itemsSubtotalAgorot)}
                </bdi>
              </dd>
            </div>
            <div>
              <dt>
                {confirmation.fulfillmentMethod === "pickup"
                  ? m.pickupLabel
                  : m.deliveryCost}
              </dt>
              <dd>
                {confirmation.fulfillmentMethod === "pickup"
                  ? m.pickupFree
                  : confirmation.deliveryFeeAgorot === null
                    ? m.confirmedLater
                    : formatIls(confirmation.deliveryFeeAgorot)}
              </dd>
            </div>
            {confirmation.finalTotalAgorot === null ? null : (
              <div>
                <dt>{m.total}</dt>
                <dd>
                  <bdi dir="ltr">
                    {formatIls(confirmation.finalTotalAgorot)}
                  </bdi>
                </dd>
              </div>
            )}
            <div>
              <dt>{m.paymentMethod}</dt>
              <dd>{m.cashOnDelivery}</dd>
            </div>
          </dl>
        </details>
        <Link href="/">{m.backToStore}</Link>
      </section>
      {suggestAccount ? (
        <aside className="account-card account-suggestion">
          <p className="account-note">{m.accountSuggestion}</p>
          <Link href="/account?mode=create&next=/account/orders">
            {m.createAccount}
          </Link>
        </aside>
      ) : null}
    </main>
  );
}
