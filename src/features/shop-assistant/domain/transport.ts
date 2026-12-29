/** The customer channels the assistant answers on. */
export const shopChannels = [
  "whatsapp",
  "instagram",
  "messenger",
  "email",
] as const;
export type ShopChannel = (typeof shopChannels)[number];

/** One customer message as delivered by a channel provider (or the simulator). */
export interface InboundMessage {
  provider: string;
  providerMessageId: string;
  /** WhatsApp: the customer's number. Other channels may leave it empty until the customer gives one. */
  fromE164: string;
  text: string;
  receivedAt: Date;
  /** Defaults to WhatsApp. */
  channel?: ShopChannel;
  /** Instagram or Messenger sender id, or the email address. Required outside WhatsApp. */
  senderId?: string;
  /** A display name from the platform (profile name or email "From" name), for the inbox only. */
  senderLabel?: string;
}

/** Sends a text reply. Implementations: the simulator (stores only) and one sender per channel. */
export interface MessageSender {
  readonly provider: string;
  /** `to` is the E.164 number on WhatsApp, the sender id on Instagram/Messenger, the address on email. */
  sendText(
    to: string,
    text: string,
  ): Promise<{ providerMessageId: string | null }>;
}
