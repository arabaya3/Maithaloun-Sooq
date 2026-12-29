import type { StreamTextTransform, TextStreamPart, ToolSet } from "ai";

import {
  checkGrounding,
  draftQuestion,
  GROUNDING_REPLIES,
  withoutUngroundedFigures,
  type GroundingViolation,
} from "../domain/grounding";

/** The text shown in place of a reply that failed the grounding check. */
export function groundedReplacement(input: {
  text: string;
  violation: GroundingViolation;
  evidence: readonly string[];
  preparedCard: boolean;
  draftMissing: readonly string[];
}): string {
  if (input.violation === "premature_success") {
    return input.preparedCard
      ? GROUNDING_REPLIES.premature_success_with_card
      : GROUNDING_REPLIES.premature_success;
  }
  // Keep what can be shown (usually the question the owner must answer) and drop only the unconfirmed figures.
  const kept = withoutUngroundedFigures(input);
  if (
    kept &&
    !checkGrounding({ text: kept, evidence: input.evidence }) &&
    (/[؟?]/u.test(kept) || kept.length >= 20)
  ) {
    return kept;
  }
  return draftQuestion(input.draftMissing) ?? GROUNDING_REPLIES.ungrounded_figure;
}

// Each text part is held until it ends, checked against the conversation's evidence, then released or replaced.
export function groundingTransform<TOOLS extends ToolSet>(
  priorEvidence: readonly string[],
  onBlocked: (violation: GroundingViolation) => void,
): StreamTextTransform<TOOLS> {
  return () => {
    const evidence: string[] = [...priorEvidence];
    const buffers = new Map<string, string>();
    let preparedCard = false;
    let draftMissing: string[] = [];
    return new TransformStream<TextStreamPart<TOOLS>, TextStreamPart<TOOLS>>({
      transform(chunk, controller) {
        if (chunk.type === "tool-result") {
          const output = chunk.output as {
            status?: unknown;
            missing?: unknown;
          } | null;
          evidence.push(JSON.stringify(output ?? null));
          if (output?.status === "awaiting_confirmation") preparedCard = true;
          if (output?.status === "draft") {
            draftMissing = Array.isArray(output.missing)
              ? output.missing.filter(
                  (item): item is string => typeof item === "string",
                )
              : [];
          }
          controller.enqueue(chunk);
          return;
        }
        if (chunk.type === "text-delta") {
          buffers.set(chunk.id, (buffers.get(chunk.id) ?? "") + chunk.text);
          return;
        }
        if (chunk.type === "text-end") {
          const text = buffers.get(chunk.id) ?? "";
          buffers.delete(chunk.id);
          const violation = checkGrounding({ text, evidence });
          if (violation) onBlocked(violation);
          const released = violation
            ? groundedReplacement({
                text,
                violation,
                evidence,
                preparedCard,
                draftMissing,
              })
            : text;
          if (released) {
            controller.enqueue({
              type: "text-delta",
              id: chunk.id,
              text: released,
            } as TextStreamPart<TOOLS>);
          }
          controller.enqueue(chunk);
          return;
        }
        controller.enqueue(chunk);
      },
    });
  };
}

/** What earlier turns established: the owner's own words and the tool results, never the model's prose. */
export function conversationEvidence(
  messages: ReadonlyArray<{ role: string; parts: readonly unknown[] }>,
): string[] {
  const evidence: string[] = [];
  for (const message of messages) {
    for (const part of message.parts) {
      const item = part as { type?: string; text?: unknown; output?: unknown };
      if (message.role === "user" && item.type === "text") {
        evidence.push(String(item.text ?? ""));
      } else if (item.type?.startsWith("tool-") && item.output !== undefined) {
        evidence.push(JSON.stringify(item.output));
      }
    }
  }
  return evidence;
}
