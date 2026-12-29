import "server-only";

import { randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import sharp from "sharp";

export async function uploadProductPhoto(image: Buffer): Promise<{
  src: string;
  width: number;
  height: number;
}> {
  const url = process.env.SUPABASE_URL;
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secret) throw new Error("STORAGE_NOT_CONFIGURED");
  const client = createClient(url, secret, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const bucket = "product-images";
  const bucketResult = await client.storage.getBucket(bucket);
  if (bucketResult.error) {
    const created = await client.storage.createBucket(bucket, {
      public: true,
      allowedMimeTypes: ["image/webp"],
      fileSizeLimit: "5MB",
    });
    if (created.error) throw new Error("STORAGE_BUCKET_FAILED");
  }
  const path = `products/${randomUUID()}.webp`;
  const upload = await client.storage.from(bucket).upload(path, image, {
    contentType: "image/webp",
    cacheControl: "31536000",
    upsert: false,
  });
  if (upload.error) throw new Error("STORAGE_UPLOAD_FAILED");
  const metadata = await sharp(image).metadata();
  const publicUrl = client.storage.from(bucket).getPublicUrl(path)
    .data.publicUrl;
  return {
    src: publicUrl,
    width: metadata.width ?? 1_024,
    height: metadata.height ?? 1_024,
  };
}

const PUBLIC_PRODUCT_PATH =
  /\/storage\/v1\/object\/public\/product-images\/(products\/[0-9a-f-]{36}\.webp)$/;

// Only files this store created can be removed; any other URL is ignored.
export async function removeProductPhoto(src: string): Promise<boolean> {
  const url = process.env.SUPABASE_URL;
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!url || !secret) return false;
  let path: string | undefined;
  try {
    const parsed = new URL(src);
    if (parsed.origin !== new URL(url).origin) return false;
    path = PUBLIC_PRODUCT_PATH.exec(parsed.pathname)?.[1];
  } catch {
    return false;
  }
  if (!path) return false;
  const client = createClient(url, secret, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const removed = await client.storage.from("product-images").remove([path]);
  return !removed.error;
}
