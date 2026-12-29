import "server-only";

import {
  PHOTO_SALE_INSTRUCTIONS,
  photoSaleJsonSchema,
} from "@/features/sales/domain/photo-sale";

import { isFakeAiEnabled } from "./fake-mode";
import { requestStructuredJson, type AiContentPart } from "./openai-client";

export interface SalePhotoRecognizer {
  readonly model: string;
  /** Returns raw model output; the caller validates it. */
  recognize(input: {
    photos: readonly Buffer[];
    catalogList: string;
  }): Promise<unknown>;
}

function openAiRecognizer(): SalePhotoRecognizer {
  const model = process.env.OPENAI_VISION_MODEL ?? "gpt-4.1-mini";
  return {
    model,
    // Only the photos and the public product names are sent: no costs, stock, customers or history.
    recognize({ photos, catalogList }) {
      const images = photos.map((bytes): AiContentPart => ({
        type: "input_image",
        image_url: `data:image/jpeg;base64,${bytes.toString("base64")}`,
        detail: "high",
      }));
      return requestStructuredJson({
        model,
        schemaName: "photo_sale",
        schema: photoSaleJsonSchema,
        instructions: PHOTO_SALE_INSTRUCTIONS,
        content: [
          {
            type: "input_text",
            text: `Catalog (number. name):\n${catalogList}\n\nThere are ${photos.length} photo(s), numbered from 1 in order.`,
          },
          ...images,
        ],
        timeoutMs: 50_000,
      });
    },
  };
}

// Deterministic stand-in for development and browser tests; never active in production.
const fakeRecognizer: SalePhotoRecognizer = {
  model: "fake-photo-sale-model",
  async recognize() {
    return {
      items: [
        {
          readName: "سائل جلي",
          size: "",
          catalogRef: 1,
          quantity: 2,
          confidence: 0.92,
          photo: 1,
        },
        {
          readName: "Unknown spray",
          size: "",
          catalogRef: 0,
          quantity: 1,
          confidence: 0.2,
          photo: 1,
        },
      ],
      warnings: [],
    };
  },
};

export function getSalePhotoRecognizer(): SalePhotoRecognizer {
  return isFakeAiEnabled() ? fakeRecognizer : openAiRecognizer();
}
