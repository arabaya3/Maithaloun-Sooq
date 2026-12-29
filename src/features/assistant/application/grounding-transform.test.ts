import { describe, expect, it } from "vitest";

import {
  checkGrounding,
  draftQuestion,
  withoutUngroundedFigures,
} from "../domain/grounding";
import {
  conversationEvidence,
  groundedReplacement,
} from "./grounding-transform";

// The real-model reply that was replaced by "ما عندي رقم مؤكد…": a derived total the tools never returned.
const draftOutput = JSON.stringify({
  status: "draft",
  state: "needs_clarification",
  fields: [
    { field: "price", value: "6 ₪" },
    { field: "openingUnitCost", value: "4 ₪" },
    { field: "openingQuantity", value: "12" },
  ],
  missing: ["حالة الظهور"],
});

describe("a clarifying question survives the figure check", () => {
  const reply =
    "جهّزت مسودة أريال: السعر 6 ₪ والتكلفة 4 ₪ و12 حبة بالمخزون.\nيعني قيمة البضاعة 48 ₪. بدك ينزل منشور بالمتجر ولا يضل مسودة؟";

  it("drops only the sentence with the unconfirmed figure", () => {
    expect(checkGrounding({ text: reply, evidence: [draftOutput] })).toBe(
      "ungrounded_figure",
    );
    const kept = withoutUngroundedFigures({
      text: reply,
      evidence: [draftOutput],
    });
    expect(kept).not.toContain("48");
    expect(kept).toContain("بدك ينزل منشور");
    expect(kept).toContain("6 ₪");
  });

  it("asks the draft's missing question instead of the generic fallback", () => {
    expect(
      groundedReplacement({
        text: "قيمة البضاعة 48 ₪.",
        violation: "ungrounded_figure",
        evidence: [draftOutput],
        preparedCard: false,
        draftMissing: ["حالة الظهور"],
      }),
    ).toBe("بدك المنتج ينزل منشور بالمتجر، ولا يضل مسودة مخفية؟");
    expect(draftQuestion(["سعر البيع"])).toBe("ناقصني للمسودة: سعر البيع.");
    expect(draftQuestion([])).toBeNull();
  });

  it("keeps the premature-success replacement whole", () => {
    expect(
      groundedReplacement({
        text: "تمت إضافة المنتج بسعر 6 ₪ وهل بدك شي ثاني؟",
        violation: "premature_success",
        evidence: [draftOutput],
        preparedCard: false,
        draftMissing: [],
      }),
    ).toContain("لم يُنفَّذ");
  });

  it("counts figures from earlier turns, not from the model's own prose", () => {
    const evidence = conversationEvidence([
      { role: "user", parts: [{ type: "text", text: "السعر 30 شيكل" }] },
      { role: "assistant", parts: [{ type: "text", text: "التكلفة 99 ₪" }] },
      {
        role: "assistant",
        parts: [{ type: "tool-getProductDetails", output: { price: "14 ₪" } }],
      },
    ]);
    expect(
      checkGrounding({ text: "بسعر 30 ₪ أو 14 ₪، تمام؟", evidence }),
    ).toBeNull();
    expect(checkGrounding({ text: "التكلفة 99 ₪", evidence })).toBe(
      "ungrounded_figure",
    );
  });
});
