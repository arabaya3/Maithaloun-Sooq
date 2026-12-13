import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";

import { IPHONE_USER_AGENT, cartLink, login, withTestDb } from "./support";

// The store opened from the home screen stays open for days. A product published while it sat in the
// background must show when the shopper comes back, without a manual reload, keeping cart and scroll.

const NAME = "منتج تجربة رجوع الاختصار";
const RENAMED = `${NAME} بعد عودة الاتصال`;

test.describe.configure({ mode: "serial" });

test.afterAll(async () => {
  await withTestDb(async (sql) => {
    await sql`
      update products p set archived_at = now(), publication = 'hidden'
      where p.name_ar like ${NAME + "%"} and exists (
        select 1 from inventory_items i join product_variants v on v.id = i.variant_id
        where v.product_id = p.id)`;
    await sql`
      delete from products p where p.name_ar like ${NAME + "%"} and not exists (
        select 1 from inventory_items i join product_variants v on v.id = i.variant_id
        where v.product_id = p.id)`;
  });
});

/** Playwright cannot install a web app, so the page is told it runs standalone, as on the home screen. */
async function openAsHomeScreenApp(page: Page) {
  await page.addInitScript(() => {
    const original = window.matchMedia.bind(window);
    window.matchMedia = (query: string) =>
      query.includes("display-mode: standalone")
        ? ({
            matches: true,
            media: query,
            onchange: null,
            addEventListener() {},
            removeEventListener() {},
            addListener() {},
            removeListener() {},
            dispatchEvent: () => false,
          } as MediaQueryList)
        : original(query);
  });
  await page.clock.install();
  await page.goto("/");
}

async function setHidden(page: Page, hidden: boolean) {
  await page.evaluate((value) => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => value });
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (value ? "hidden" : "visible"),
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
}

test("a product published while the home-screen app was in the background shows when the shopper returns", async ({
  browser,
  page: owner,
}) => {
  test.setTimeout(240_000);
  // Warm the admin first: a cold dev server compiles the admin shell on its first visit.
  await login(owner);
  const shopperContext = await browser.newContext({
    userAgent: IPHONE_USER_AGENT,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const shopper = await shopperContext.newPage();
  await openAsHomeScreenApp(shopper);

  // A product in the cart and the list scrolled: both must survive the refresh.
  await shopper.locator(".product-card .add-button").first().click();
  await expect(await cartLink(shopper)).toHaveAccessibleName(/عدد المنتجات 1/);
  await shopper.evaluate(() => window.scrollTo(0, 700));
  await shopper.evaluate(() => {
    (window as Window & { __sameDocument?: boolean }).__sameDocument = true;
  });
  const scrollBefore = await shopper.evaluate(() => window.scrollY);
  await expect(shopper.getByText(NAME, { exact: true })).toHaveCount(0);

  // The shopper leaves the app; the owner publishes a new product from the admin meanwhile.
  await setHidden(shopper, true);
  await login(owner);
  await owner.goto("/admin/products/new");
  await owner.getByLabel("الاسم", { exact: true }).fill(NAME);
  await owner.getByLabel("القسم").selectOption({ index: 1 });
  await owner.getByLabel("السعر ₪").first().fill("7");
  await owner.locator('input[type="file"]').first().setInputFiles({
    name: "soap.png",
    mimeType: "image/png",
    buffer: await sharp({
      create: { width: 600, height: 600, channels: 3, background: "#7fb8d1" },
    })
      .png()
      .toBuffer(),
  });
  await owner.getByRole("button", { name: "حفظ ونشر في المتجر" }).click();
  await expect(owner).toHaveURL(/\?saved=ok$/, { timeout: 60_000 });
  await expect(owner.getByText("ظاهر في المتجر")).toBeVisible();

  // Two minutes later the shopper comes back to the app: no reload, no tap.
  await shopper.clock.fastForward(120_000);
  await setHidden(shopper, false);
  await expect(shopper.getByText(NAME, { exact: true }).first()).toBeAttached({
    timeout: 30_000,
  });
  expect(
    await shopper.evaluate(
      () => (window as Window & { __sameDocument?: boolean }).__sameDocument,
    ),
  ).toBe(true);
  await expect(await cartLink(shopper)).toHaveAccessibleName(/عدد المنتجات 1/);
  expect(Math.abs((await shopper.evaluate(() => window.scrollY)) - scrollBefore)).toBeLessThan(80);

  // The connection drops; a change made meanwhile shows as soon as it returns.
  await shopperContext.setOffline(true);
  await withTestDb(
    (sql) => sql`update products set name_ar = ${RENAMED} where name_ar = ${NAME}`,
  );
  await shopper.clock.fastForward(20_000);
  await shopperContext.setOffline(false);
  await expect(shopper.getByText(RENAMED, { exact: true }).first()).toBeAttached({
    timeout: 30_000,
  });
  await expect(await cartLink(shopper)).toHaveAccessibleName(/عدد المنتجات 1/);

  // Opening the app again starts on the current list, with the same cart.
  const reopened = await shopperContext.newPage();
  await reopened.goto("/");
  await expect(reopened.getByText(RENAMED, { exact: true }).first()).toBeAttached();
  await expect(await cartLink(reopened)).toHaveAccessibleName(/عدد المنتجات 1/);
  await shopperContext.close();
});
