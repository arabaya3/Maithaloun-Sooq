import type { MetadataRoute } from "next";

import { baseMetadata } from "./base-metadata";

const privatePaths = ["/cart", "/checkout", "/orders"];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: [
        "/admin",
        "/api",
        ...privatePaths,
        ...privatePaths.map((path) => `/en${path}`),
      ],
    },
    sitemap: `${String(baseMetadata.metadataBase).replace(/\/$/, "")}/sitemap.xml`,
  };
}
