import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";

import {
  adminCatalogService,
  catalogAuthoringService,
  inventoryService,
} from "@/features/admin/application/admin-services";
import { listAssignableCategories } from "@/features/catalog/infrastructure/category-queries";
import { createProductImageAnalyzer } from "@/server/ai/product-image-analyzer";
import { db } from "@/server/db/db";
import {
  getMediaRoot,
  MEDIA_PRODUCT_FILE,
  MEDIA_PRODUCT_PREFIX,
} from "@/server/storage/media-root";
import {
  DEV_PRODUCT_IMAGE_PREFIX,
  getProductImageStore,
  readDevProductImage,
} from "@/server/storage/product-images";

import { getBackgroundRemover } from "./background-remover";
import { ProductIntakeService } from "./intake-service";
import { getScopeSearcher } from "./market-research";

/** Only files this store wrote are read back: the dev folder, the media folder, or our Supabase bucket. */
async function readStoredImage(src: string): Promise<Buffer> {
  if (src.startsWith(DEV_PRODUCT_IMAGE_PREFIX)) {
    const bytes = await readDevProductImage(
      src.slice(DEV_PRODUCT_IMAGE_PREFIX.length),
    );
    if (bytes) return bytes;
  }
  const root = getMediaRoot();
  const file = src.slice(MEDIA_PRODUCT_PREFIX.length);
  if (
    root &&
    src.startsWith(MEDIA_PRODUCT_PREFIX) &&
    MEDIA_PRODUCT_FILE.test(file)
  )
    return readFile(path.join(root, "public", "products", file));
  const supabase = process.env.SUPABASE_URL;
  if (supabase && /^https:\/\//.test(src)) {
    const url = new URL(src);
    if (
      url.origin === new URL(supabase).origin &&
      url.pathname.startsWith(
        "/storage/v1/object/public/product-images/products/",
      )
    ) {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(20_000),
      });
      if (response.ok) return Buffer.from(await response.arrayBuffer());
    }
  }
  throw new Error("IMAGE_NOT_FOUND");
}

export const productIntakeService = new ProductIntakeService({
  database: db,
  catalog: adminCatalogService,
  authoring: catalogAuthoringService,
  inventory: inventoryService,
  images: getProductImageStore,
  analyzer: createProductImageAnalyzer,
  remover: getBackgroundRemover,
  searcher: getScopeSearcher,
  readImage: readStoredImage,
  categories: () => listAssignableCategories(db),
});
