import withSerwistInit from "@serwist/next";
import type { NextConfig } from "next";

const withSerwist = withSerwistInit({
  swSrc: "src/app/sw.ts",
  swDest: "public/sw.js",
  additionalPrecacheEntries: [
    { url: "/~offline", revision: "v2" },
    { url: "/en/~offline", revision: "v2" },
    { url: "/brand/app/icon-192-v5.png", revision: null },
    { url: "/brand/app/icon-512-v5.png", revision: null },
    { url: "/brand/app/maskable-512-v5.png", revision: null },
  ],
  disable: process.env.NODE_ENV !== "production",
});

// The social renderer reads its font and logo from disk; nothing imports them, so without this the
// trace leaves them out of the Vercel function and every image fails to render.
const socialRenderAssets = [
  "./src/features/social/assets/*.ttf",
  "./public/brand/kit/maytha-logo-rounded.png",
];

// The background-removal model is read from the package folder at run time, so nothing imports it.
const backgroundRemovalAssets = [
  "./node_modules/@imgly/background-removal-node/dist/**",
  "./node_modules/.pnpm/@imgly+background-removal-node@*/node_modules/@imgly/background-removal-node/dist/**",
];

const nextConfig: NextConfig = {
  // Self-hosted Docker image: a minimal Node server with only the files it needs.
  output: "standalone",
  poweredByHeader: false,
  // Self-hosted background removal for «أضف منتجات بالصور»: native ONNX runtime and model files on disk.
  serverExternalPackages: [
    "@imgly/background-removal-node",
    "onnxruntime-node",
  ],
  // Storefront pages live under app/[locale]; unmatched addresses get one static page with no layout.
  experimental: { globalNotFound: true },
  reactStrictMode: true,
  devIndicators: false,
  // The e2e suite opens every route in one long run. Disposing idle routes makes webpack compile them
  // again and again until the heap fills and the server restarts mid-test, so that run keeps them.
  ...(process.env.E2E_DEV_SERVER === "1"
    ? { onDemandEntries: { maxInactiveAge: 3_600_000, pagesBufferLength: 500 } }
    : {}),
  outputFileTracingIncludes: {
    "/admin/social": socialRenderAssets,
    "/admin/social/**": socialRenderAssets,
    "/api/cron/social": socialRenderAssets,
    "/admin/api/product-intake/**": backgroundRemovalAssets,
  },
  images: {
    // Uploaded product images get a new random name on every upload, so an optimized copy never goes
    // stale: keep it for 31 days instead of re-transforming it every few hours (Hobby image limits).
    minimumCacheTTL: 2_678_400,
    // The storefront is mobile-first and its widest image is under 1920px; 2048/3840 variants only
    // added transformations nobody needed.
    deviceSizes: [640, 750, 828, 1080, 1200, 1920],
    remotePatterns: [
      {
        protocol: "https",
        hostname: "*.supabase.co",
        pathname: "/storage/v1/object/public/**",
      },
    ],
  },
  async rewrites() {
    return [
      {
        source: "/.well-known/assetlinks.json",
        destination: "/api/app-links/android",
      },
      {
        source: "/.well-known/apple-app-site-association",
        destination: "/api/app-links/apple",
      },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Permissions-Policy",
            value: "camera=(self), microphone=(self), geolocation=()",
          },
        ],
      },
      {
        source: "/assets/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        source: "/brand/app/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "public, max-age=0, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
      {
        source: "/checkout",
        headers: [
          { key: "Cache-Control", value: "no-store, max-age=0" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      {
        source: "/orders/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store, max-age=0" },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
      {
        source: "/api/orders",
        headers: [
          { key: "Cache-Control", value: "no-store, max-age=0" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      {
        source: "/account/:path*",
        headers: [
          { key: "Cache-Control", value: "private, no-store, max-age=0" },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
      {
        source: "/account",
        headers: [
          { key: "Cache-Control", value: "private, no-store, max-age=0" },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
      {
        source: "/favorites",
        headers: [
          { key: "Cache-Control", value: "private, no-store, max-age=0" },
        ],
      },
      {
        source: "/admin",
        headers: [
          { key: "Cache-Control", value: "no-store, max-age=0" },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
      {
        source: "/admin/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store, max-age=0" },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
    ];
  },
};

export default withSerwist(nextConfig);
