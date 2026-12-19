import "server-only";

import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import sharp from "sharp";

import { isFakeAiEnabled } from "@/server/ai/fake-mode";

/** Returns a PNG of the same size whose alpha channel is the product, 0 on the background. */
export type BackgroundRemover = (png: Buffer) => Promise<Buffer>;

/** The package's dist folder (ONNX model and wasm), wherever pnpm or the standalone build put it. */
function modelFolder(): string {
  const resolve = createRequire(
    path.join(process.cwd(), "package.json"),
  ).resolve;
  return path.dirname(resolve("@imgly/background-removal-node"));
}

/**
 * Self-hosted segmentation (@imgly/background-removal-node, ONNX on the server's CPU). It only masks
 * pixels: the product, its packaging, logo and label are the photo's own pixels, never redrawn.
 */
function imglyRemover(): BackgroundRemover {
  return async (png) => {
    const { removeBackground } = await import("@imgly/background-removal-node");
    const publicPath = pathToFileURL(modelFolder() + path.sep).href;
    const blob = await removeBackground(
      new Blob([new Uint8Array(png)], { type: "image/png" }),
      {
        publicPath,
        model: "medium",
        output: { format: "image/png", quality: 1 },
      },
    );
    return Buffer.from(await blob.arrayBuffer());
  };
}

/**
 * Test stand-in: everything close to the photo's corner colour is background. Deterministic and
 * offline, so the e2e run never loads the model.
 */
const fakeRemover: BackgroundRemover = async (png) => {
  const { data, info } = await sharp(png)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const [r0, g0, b0] = [data[0]!, data[1]!, data[2]!];
  const rgba = Buffer.alloc(info.width * info.height * 4);
  for (let pixel = 0; pixel < info.width * info.height; pixel += 1) {
    const r = data[pixel * 3]!;
    const g = data[pixel * 3 + 1]!;
    const b = data[pixel * 3 + 2]!;
    const distance = Math.abs(r - r0) + Math.abs(g - g0) + Math.abs(b - b0);
    rgba[pixel * 4] = r;
    rgba[pixel * 4 + 1] = g;
    rgba[pixel * 4 + 2] = b;
    rgba[pixel * 4 + 3] = distance > 60 ? 255 : 0;
  }
  return sharp(rgba, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .png()
    .toBuffer();
};

export function getBackgroundRemover(): BackgroundRemover {
  return isFakeAiEnabled() ? fakeRemover : imglyRemover();
}
