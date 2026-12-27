import type { MetadataRoute } from "next";

import { storefrontCategories } from "@/features/catalog/infrastructure/category-repository";
import { productRepository } from "@/features/catalog/infrastructure/product-repository";
import { baseMetadata } from "./base-metadata";

export const revalidate = 3600;

const staticPaths = [
  "/",
  "/products",
  "/categories",
  "/offers",
  "/brands",
  "/delivery",
  "/contact",
  "/about",
  "/privacy",
  "/terms",
  "/returns",
];

// Arabic lives at the root and English under /en; each entry lists both.
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const origin = String(baseMetadata.metadataBase ?? "http://localhost:3000").replace(/\/$/, "");
  const entry = (path: string): MetadataRoute.Sitemap[number] => {
    const en = path === "/" ? "/en" : `/en${path}`;
    return {
      url: `${origin}${path}`,
      alternates: { languages: { ar: `${origin}${path}`, en: `${origin}${en}` } },
    };
  };
  const paths = [...staticPaths];
  try {
    const [products, categories] = await Promise.all([
      productRepository.list(),
      storefrontCategories(),
    ]);
    paths.push(...categories.map((category) => `/categories/${category.code}`));
    paths.push(...products.map((product) => `/products/${product.slug}`));
  } catch {
    // Builds without a database still publish the fixed pages.
  }
  return paths.map(entry);
}
