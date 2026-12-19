import "server-only";

import sharp from "sharp";

import {
  assessIsolation,
  mainComponent,
  type IsolationQuality,
} from "../domain/isolation";
import type { BackgroundRemover } from "./background-remover";

const MAX_INPUT_BYTES = 12 * 1024 * 1024;
const MAX_PIXELS = 40_000_000;
const ALLOWED_FORMATS = new Set(["jpeg", "png", "webp", "heif"]);
const WORK_SIDE = 1_600;
const ANALYSIS_SIDE = 400;
export const OUTPUT_SIDE = 1_200;
/** White space around the product on each side, as a share of the square. */
const PADDING = 0.1;

export class PhotoInputError extends Error {
  constructor() {
    super("INVALID_IMAGE");
  }
}

/** Upright, bounded and stripped of metadata; the format is read from the bytes, never the name. */
export async function normalizePhoto(bytes: Buffer): Promise<Buffer> {
  if (!bytes.byteLength || bytes.byteLength > MAX_INPUT_BYTES)
    throw new PhotoInputError();
  let metadata;
  try {
    metadata = await sharp(bytes).metadata();
  } catch {
    throw new PhotoInputError();
  }
  if (
    !metadata.format ||
    !ALLOWED_FORMATS.has(metadata.format) ||
    !metadata.width ||
    !metadata.height ||
    metadata.width * metadata.height > MAX_PIXELS
  )
    throw new PhotoInputError();
  return sharp(bytes)
    .rotate()
    .resize(WORK_SIDE, WORK_SIDE, { fit: "inside", withoutEnlargement: true })
    .png()
    .toBuffer();
}

export async function originalAsWebp(png: Buffer): Promise<Buffer> {
  return sharp(png)
    .flatten({ background: "#ffffff" })
    .webp({ quality: 88 })
    .toBuffer();
}

/** JPEG for the vision model, which reads the declared type. */
export async function forAnalysis(png: Buffer): Promise<Buffer> {
  return sharp(png)
    .resize(1_280, 1_280, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 85 })
    .toBuffer();
}

/** The middle of the photo, for a retry when side objects confused the first cut-out. */
export async function centreCrop(png: Buffer, share = 0.7): Promise<Buffer> {
  const { width = 0, height = 0 } = await sharp(png).metadata();
  const cropWidth = Math.max(1, Math.round(width * share));
  const cropHeight = Math.max(1, Math.round(height * share));
  return sharp(png)
    .extract({
      left: Math.floor((width - cropWidth) / 2),
      top: Math.floor((height - cropHeight) / 2),
      width: cropWidth,
      height: cropHeight,
    })
    .png()
    .toBuffer();
}

export interface IsolatedPhoto {
  webp: Buffer | null;
  quality: IsolationQuality;
}

/**
 * Cuts the product out, keeps only the main piece, crops to it and centres it on a white square.
 * The product's pixels are copied as they are; the only global change is a light brightness,
 * saturation and sharpness lift.
 */
export async function isolateProduct(
  png: Buffer,
  remove: BackgroundRemover,
): Promise<IsolatedPhoto> {
  const cutout = await remove(png);
  const full = await sharp(cutout)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = full.info;

  const small = await sharp(cutout)
    .ensureAlpha()
    .extractChannel(3)
    .resize(ANALYSIS_SIDE, ANALYSIS_SIDE, { fit: "inside" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const mask = new Uint8Array(small.info.width * small.info.height);
  for (let index = 0; index < mask.length; index += 1)
    mask[index] = small.data[index]! > 128 ? 1 : 0;
  const component = mainComponent(mask, small.info.width, small.info.height);
  const quality = assessIsolation({
    width: small.info.width,
    height: small.info.height,
    result: component,
  });
  if (!component.box) return { webp: null, quality };

  // Side objects are dropped by multiplying the cut-out's alpha by the kept piece, scaled back up.
  const keep = Buffer.from(component.keep.map((value) => value * 255));
  const keepFull = await sharp(keep, {
    raw: { width: small.info.width, height: small.info.height, channels: 1 },
  })
    .resize(width, height, { fit: "fill", kernel: "nearest" })
    .blur(1.2)
    .extractChannel(0)
    .raw()
    .toBuffer();
  if (keepFull.length !== width * height) throw new Error("MASK_SIZE");
  const rgba = Buffer.from(full.data);
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const alpha = rgba[pixel * 4 + 3]!;
    rgba[pixel * 4 + 3] = Math.min(alpha, keepFull[pixel]!);
  }

  const scaleX = width / small.info.width;
  const scaleY = height / small.info.height;
  const left = Math.max(0, Math.floor((component.box.left - 1) * scaleX));
  const top = Math.max(0, Math.floor((component.box.top - 1) * scaleY));
  const right = Math.min(
    width,
    Math.ceil((component.box.left + component.box.width + 1) * scaleX),
  );
  const bottom = Math.min(
    height,
    Math.ceil((component.box.top + component.box.height + 1) * scaleY),
  );
  const inner = Math.round(OUTPUT_SIDE * (1 - 2 * PADDING));
  const product = await sharp(rgba, { raw: { width, height, channels: 4 } })
    .extract({ left, top, width: right - left, height: bottom - top })
    .resize(inner, inner, { fit: "inside", withoutEnlargement: false })
    .png()
    .toBuffer();
  const webp = await sharp({
    create: {
      width: OUTPUT_SIDE,
      height: OUTPUT_SIDE,
      channels: 3,
      background: "#ffffff",
    },
  })
    .composite([{ input: product, gravity: "centre" }])
    .modulate({ brightness: 1.02, saturation: 1.04 })
    .sharpen({ sigma: 0.5 })
    .webp({ quality: 90 })
    .toBuffer();
  return { webp, quality };
}
