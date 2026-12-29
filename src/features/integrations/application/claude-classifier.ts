import "server-only";

import { createAnthropic } from "@ai-sdk/anthropic";
import { generateText } from "ai";

import { isFakeAiEnabled } from "@/server/ai/fake-mode";
import { errorCode, logEvent } from "@/server/log/ops-log";

import {
  CLASSIFIER_INSTRUCTIONS,
  fakeClassify,
  parseClassifierOutput,
  type MessageKind,
} from "../domain/classification";
import type { NormalizedInbound } from "../domain/inbound";

const DEFAULT_CLASSIFIER_MODEL = "claude-haiku-4-5";

/** A small, cheap Claude call that only sorts the message; it never answers anyone. */
export async function classifyWithClaude(
  message: Pick<NormalizedInbound, "text" | "subject" | "attachments">,
): Promise<MessageKind> {
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (isFakeAiEnabled() || !apiKey) return fakeClassify(message);
  try {
    const result = await generateText({
      model: createAnthropic({ apiKey })(
        process.env.INTEGRATIONS_CLASSIFIER_MODEL?.trim() ||
          DEFAULT_CLASSIFIER_MODEL,
      ),
      instructions: CLASSIFIER_INSTRUCTIONS,
      prompt: JSON.stringify({
        subject: message.subject ?? null,
        text: message.text.slice(0, 1500),
        attachments: message.attachments.map((item) => ({
          type: item.mimeType,
          name: item.filename,
        })),
      }),
      maxOutputTokens: 30,
      maxRetries: 1,
    });
    return parseClassifierOutput(result.text);
  } catch (error) {
    logEvent("warn", "integrations.classifier_failed", {
      code: errorCode(error),
    });
    return fakeClassify(message);
  }
}
