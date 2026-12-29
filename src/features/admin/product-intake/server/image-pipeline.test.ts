import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { centreCrop, isolateProduct, OUTPUT_SIDE } from "./image-pipeline";

/** A white table photo: a blue bottle in the middle and a small red cap lying at the side. */
async function photo() {
  const bottle = await sharp({
    create: { width: 200, height: 420, channels: 3, background: "#1d4ed8" },
  })
    .png()
    .toBuffer();
  const cap = await sharp({
    create: { width: 60, height: 60, channels: 3, background: "#dc2626" },
  })
    .png()
    .toBuffer();
  return sharp({
    create: { width: 800, height: 600, channels: 3, background: "#f4f4f4" },
  })
    .composite([
      { input: bottle, left: 300, top: 90 },
      { input: cap, left: 20, top: 520 },
    ])
    .png()
    .toBuffer();
}

/** Same stand-in the e2e run uses: everything near the corner colour is background. */
async function cornerRemover(png: Buffer) {
  const { data, info } = await sharp(png)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const rgba = Buffer.alloc(info.width * info.height * 4);
  for (let pixel = 0; pixel < info.width * info.height; pixel += 1) {
    const distance =
      Math.abs(data[pixel * 3]! - data[0]!) +
      Math.abs(data[pixel * 3 + 1]! - data[1]!) +
      Math.abs(data[pixel * 3 + 2]! - data[2]!);
    data.copy(rgba, pixel * 4, pixel * 3, pixel * 3 + 3);
    rgba[pixel * 4 + 3] = distance > 60 ? 255 : 0;
  }
  return sharp(rgba, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .png()
    .toBuffer();
}

async function pixel(webp: Buffer, x: number, y: number) {
  const { data, info } = await sharp(webp)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const offset = (y * info.width + x) * info.channels;
  return [data[offset]!, data[offset + 1]!, data[offset + 2]!];
}

describe("product isolation", () => {
  it("keeps the bottle, drops the side object and centres it on a white square", async () => {
    const result = await isolateProduct(await photo(), cornerRemover);
    expect(result.quality.weak).toBe(false);
    const webp = result.webp!;
    const meta = await sharp(webp).metadata();
    expect([meta.width, meta.height]).toEqual([OUTPUT_SIDE, OUTPUT_SIDE]);
    // Corners are white padding; the middle is still the bottle's own blue.
    const corner = await pixel(webp, 5, 5);
    expect(Math.min(...corner)).toBeGreaterThan(245);
    const [r, g, b] = await pixel(webp, OUTPUT_SIDE / 2, OUTPUT_SIDE / 2);
    expect(b).toBeGreaterThan(180);
    expect(r).toBeLessThan(80);
    expect(g).toBeLessThan(110);
    // No red from the cap anywhere along the bottom-left of the result.
    for (const [x, y] of [
      [60, 1100],
      [150, 1000],
      [300, 1150],
    ] as const) {
      const [red, green] = await pixel(webp, x, y);
      expect(red - green).toBeLessThan(40);
    }
  });

  it("copies the product's own colours with no brightness, saturation or sharpness change", async () => {
    // A label colour that a brightness or saturation lift would visibly move.
    const label = await sharp({
      create: { width: 400, height: 400, channels: 3, background: "#7a5c3e" },
    })
      .png()
      .toBuffer();
    const scene = await sharp({
      create: { width: 600, height: 600, channels: 3, background: "#f4f4f4" },
    })
      .composite([{ input: label, left: 100, top: 100 }])
      .png()
      .toBuffer();
    const result = await isolateProduct(scene, cornerRemover);
    const [r, g, b] = await pixel(result.webp!, OUTPUT_SIDE / 2, OUTPUT_SIDE / 2);
    // Only lossy WebP rounding is allowed: a couple of levels, not the 2–4 % of a lift.
    expect(Math.abs(r - 0x7a)).toBeLessThanOrEqual(3);
    expect(Math.abs(g - 0x5c)).toBeLessThanOrEqual(3);
    expect(Math.abs(b - 0x3e)).toBeLessThanOrEqual(3);
  });

  it("marks a photo with no product apart from the background as weak", async () => {
    const blank = await sharp({
      create: { width: 400, height: 400, channels: 3, background: "#ffffff" },
    })
      .png()
      .toBuffer();
    const result = await isolateProduct(blank, cornerRemover);
    expect(result.webp).toBeNull();
    expect(result.quality.weak).toBe(true);
  });

  it("crops the middle of the photo for a retry", async () => {
    const meta = await sharp(await centreCrop(await photo())).metadata();
    expect([meta.width, meta.height]).toEqual([560, 420]);
  });
});
