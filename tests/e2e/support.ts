import { config as loadEnvironment } from "dotenv";
import { expect, type Page } from "@playwright/test";
import postgres from "postgres";

import { parseTestEnv } from "../../src/server/env/env-schema";
import { parseTestAdminEnv } from "../../src/test/test-admin";

loadEnvironment({ path: ".env.local", quiet: true });

export const environment = parseTestEnv({
  DATABASE_URL: process.env.DATABASE_URL,
  TEST_DATABASE_URL: process.env.TEST_DATABASE_URL,
  ORDER_RATE_LIMIT_PEPPER: process.env.ORDER_RATE_LIMIT_PEPPER,
  APP_ORIGIN: process.env.APP_ORIGIN,
  TRUST_PROXY: process.env.TRUST_PROXY,
});

export const admin = parseTestAdminEnv({
  TEST_ADMIN_USERNAME: process.env.TEST_ADMIN_USERNAME,
  TEST_ADMIN_PASSWORD: process.env.TEST_ADMIN_PASSWORD,
  TEST_ADMIN_DISPLAY_NAME: process.env.TEST_ADMIN_DISPLAY_NAME,
});

export const IPHONE_USER_AGENT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

export function trackPageIssues(page: Page) {
  const consoleErrors: string[] = [];
  const failedRequests: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("requestfailed", (request) => {
    if (request.failure()?.errorText === "net::ERR_ABORTED") return;
    failedRequests.push(`${request.method()} ${request.url()}`);
  });
  return { consoleErrors, failedRequests };
}

export async function withTestDb<T>(
  run: (sql: postgres.Sql) => Promise<T>,
): Promise<T> {
  const sql = postgres(environment.TEST_DATABASE_URL, {
    max: 1,
    prepare: false,
  });
  try {
    return await run(sql);
  } finally {
    await sql.end();
    await refreshCachedStorefront();
  }
}

/**
 * Storefront pages are served from the ISR cache. Direct database writes skip the admin actions that
 * refresh it, so the e2e server is asked to do the same. Harmless (404) against a dev server.
 */
async function refreshCachedStorefront() {
  const port = Number(process.env.E2E_PORT ?? 3000);
  try {
    const response = await fetch(
      `http://localhost:${port}/api/test/revalidate-storefront`,
      { method: "POST" },
    );
    if (!response.ok && process.env.E2E_EXTERNAL_SERVER === "1") {
      throw new Error(
        `storefront refresh failed: ${response.status} ${port} ${(await response.text()).slice(0, 200)}`,
      );
    }
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.startsWith("storefront refresh")
    ) {
      throw error;
    }
    // No server yet (global setup) or it is restarting; nothing is cached then.
  }
}

export async function loginAs(
  page: Page,
  credentials: { username: string; password: string },
) {
  await page.goto("/admin");
  if (page.url().includes("/admin/login")) {
    // Every sign-in counts toward the login limit; the suite signs in far more often than a person would.
    await withTestDb(
      (sql) => sql`delete from rate_limit_buckets where scope like 'login-%'`,
    );
    await page.getByLabel("اسم المستخدم").fill(credentials.username);
    await page.getByLabel("كلمة المرور").fill(credentials.password);
    await page
      .getByRole("button", { name: "دخول الإدارة" })
      .click({ force: true });
  }
  await expect(
    page.getByRole("heading", { name: "اليوم", level: 1 }),
  ).toBeVisible({
    // A new dev server compiles the whole admin shell for this first page.
    timeout: process.env.E2E_EXTERNAL_SERVER === "1" ? 20_000 : 60_000,
  });
}

/** The product page keeps its older editors folded under «إعدادات متقدمة». */
export async function openAdvanced(page: Page) {
  const advanced = page.locator("details.sp-advanced");
  if ((await advanced.getAttribute("open")) === null)
    await advanced.locator(":scope > summary").click();
}

export async function login(page: Page) {
  await loginAs(page, {
    username: admin.TEST_ADMIN_USERNAME,
    password: admin.TEST_ADMIN_PASSWORD,
  });
}

export async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

export async function dispatchInstallPrompt(page: Page) {
  await page.evaluate(() => {
    const event = new Event("beforeinstallprompt", { cancelable: true });
    Object.assign(event, {
      prompt: () => Promise.resolve(),
      userChoice: Promise.resolve({ outcome: "dismissed" }),
    });
    window.dispatchEvent(event);
  });
}

/**
 * The cart link the shopper sees: the bottom bar on phones, the header cart on wider screens.
 * Both are named «السلة، عدد المنتجات N».
 */
export async function cartLink(page: Page) {
  const bar = page.locator('.mobile-navigation a[href$="/cart"]');
  const header = page.locator(".cart-button");
  // Wait for whichever one this viewport shows; checking too early picked the hidden header link.
  await bar.or(header).filter({ visible: true }).first().waitFor();
  return (await bar.isVisible()) ? bar : header;
}

/**
 * Hides only the Next.js development-tools badge (<nextjs-portal>), which `next dev` draws in the
 * bottom-left corner, over the cart tab in RTL. Production builds have no such element, so there it
 * does nothing; nothing of the store itself is hidden.
 */
export async function hideDevToolsBadge(page: Page) {
  await page.addStyleTag({
    content: "nextjs-portal { display: none !important; }",
  });
}

/** Opens the cart by tapping the visible cart link, as a shopper would. */
export async function openCart(page: Page) {
  await hideDevToolsBadge(page);
  await (await cartLink(page)).click();
}
