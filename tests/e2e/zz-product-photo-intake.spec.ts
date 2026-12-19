import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";

import {
  environment,
  expectNoHorizontalOverflow,
  login,
  trackPageIssues,
  withTestDb,
} from "./support";

// AI_FAKE_MODE=1 on the e2e server: the photo reading, the cut-out and the web search are the
// deterministic test doubles, so nothing leaves the machine.
const RARE = "منظف تجربة الصور نادر";
// The e2e server trusts changes only from its own origin.
const ORIGIN = process.env.E2E_PORT
  ? `http://localhost:${process.env.E2E_PORT}`
  : environment.APP_ORIGIN;

test.describe.configure({ mode: "serial" });

async function cleanUp() {
  await withTestDb(async (sql) => {
    await sql`delete from product_intake_batches`;
    await sql`
      update products p set archived_at = now(), publication = 'hidden'
      where p.domain_id like 'photo-%' and exists (
        select 1 from inventory_items i join product_variants v on v.id = i.variant_id
        where v.product_id = p.id)`;
    await sql`
      delete from products p where p.domain_id like 'photo-%' and not exists (
        select 1 from inventory_items i join product_variants v on v.id = i.variant_id
        where v.product_id = p.id)`;
  });
}

test.beforeAll(cleanUp);
test.afterAll(cleanUp);

/** A product on a plain white table, or (weak) a close-up with no background to remove. */
async function photo(name: string, kind: "product" | "back" | "closeup") {
  const body = await sharp({
    create: {
      width: kind === "closeup" ? 600 : 180,
      height: kind === "closeup" ? 600 : 380,
      channels: 3,
      background: kind === "back" ? "#7c3aed" : "#a21caf",
    },
  })
    .png()
    .toBuffer();
  const buffer =
    kind === "closeup"
      ? body
      : await sharp({
          create: {
            width: 600,
            height: 600,
            channels: 3,
            background: "#ffffff",
          },
        })
          .composite([{ input: body, left: 210, top: 110 }])
          .jpeg()
          .toBuffer();
  return {
    name,
    mimeType: kind === "closeup" ? "image/png" : "image/jpeg",
    buffer,
  };
}

async function axe(page: Page) {
  const result = await new AxeBuilder({ page })
    .include("main")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(
    result.violations.map((violation) => ({
      id: violation.id,
      nodes: violation.nodes.map((node) => node.target.join(" ")),
    })),
  ).toEqual([]);
}

test("photo intake: group photos, read, research, review and publish once", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const issues = trackPageIssues(page);
  await login(page);
  await page.goto("/admin/products/new/batch");
  await expect(
    page.getByRole("heading", { name: "أضف منتجات بالصور", level: 1 }),
  ).toBeVisible();

  await page
    .getByTestId("pi-upload")
    .setInputFiles([
      await photo("front.jpg", "product"),
      await photo("back.jpg", "back"),
      await photo("closeup.png", "closeup"),
    ]);
  await expect(page.locator(".pi-group")).toHaveCount(3);
  const checkboxes = page.getByRole("checkbox", { name: "تحديد" });
  await checkboxes.nth(0).check();
  await checkboxes.nth(1).check();
  await page.getByRole("button", { name: "اجمعي المحدد في منتج واحد" }).click();
  await expect(page.locator(".pi-group")).toHaveCount(2);
  await expectNoHorizontalOverflow(page);
  await page.getByRole("button", { name: "حلّلي 2 منتج" }).click();

  const items = page.getByTestId("pi-item");
  await expect(items).toHaveCount(2, { timeout: 90_000 });
  const first = items.nth(0);
  const second = items.nth(1);

  // Reading: suggested fields, the unsure size marked for review.
  await expect(first.getByRole("textbox", { name: /اسم المنتج/ })).toHaveValue(
    "منظف أرضيات بالخزامى",
  );
  await expect(first.getByRole("textbox", { name: /الحجم/ })).toHaveValue(
    "1 لتر",
  );
  await expect(
    first.locator(".pi-field", { hasText: "الحجم" }).getByText("راجعي"),
  ).toBeVisible();
  // Two photos in the first product, each with its original and clean result side by side.
  await expect(first.locator("fieldset.pi-group")).toHaveCount(2);
  await expect(
    first.getByRole("img", { name: "الصورة بعد إزالة الخلفية" }),
  ).toHaveCount(2);
  await expect(
    first.getByRole("radio", { name: "بخلفية بيضاء" }).first(),
  ).toBeChecked();
  // The close-up has nothing to cut away: flagged as weak, the original stays chosen.
  await expect(second.getByTestId("pi-weak")).toBeVisible();
  await expect(
    second.getByRole("radio", { name: "الأصلية" }).first(),
  ).toBeChecked();

  // Market price: searched in Jenin and the West Bank, enough evidence, offer flagged.
  await first.getByRole("button", { name: "ابحثي عن سعر السوق" }).click();
  const market = first.getByTestId("pi-market");
  await expect(market).toContainText("جنين والضفة الغربية");
  await expect(market).toContainText("الوسط: 12.70 ₪");
  await expect(market).toContainText("عرض مؤقت");
  await expect(market).toContainText("توصيل منفصل 15.00 ₪");
  await expect(market).toContainText("https://jenin-store.example/p/1");

  await first.getByRole("textbox", { name: /تكلفة القطعة/ }).fill("8");
  await expect(first.getByTestId("pi-profit")).toHaveText("—");
  await first.getByRole("button", { name: "استخدمي المقترح" }).click();
  await expect(first.getByRole("textbox", { name: /سعر البيع/ })).toHaveValue(
    "12.50",
  );
  await expect(first.getByTestId("pi-profit")).toHaveText("4.50 ₪");
  await first.getByRole("textbox", { name: /الكمية في المخزون/ }).fill("5");
  await first
    .getByRole("combobox", { name: /القسم/ })
    .selectOption({ index: 1 });
  const duplicates = first.getByTestId("pi-duplicates");
  if (await duplicates.isVisible())
    await duplicates.getByRole("checkbox").check();
  await first.getByRole("button", { name: "حفظ كمسودة" }).click();
  await expect(first.getByText("حُفظت المسودة.")).toBeVisible();

  // A product the market search knows nothing about: no invented price.
  await second.getByRole("textbox", { name: /اسم المنتج/ }).fill(RARE);
  await second
    .getByRole("combobox", { name: /القسم/ })
    .selectOption({ index: 1 });
  await second.getByRole("button", { name: "ابحثي عن سعر السوق" }).click();
  await expect(second.getByTestId("pi-market")).toContainText(
    "أسعار السوق غير كافية",
  );
  await expect(second.getByText("السعر المقترح")).toHaveCount(0);
  await second.getByRole("textbox", { name: /سعر البيع/ }).fill("9");
  const secondDuplicates = second.getByTestId("pi-duplicates");
  if (await secondDuplicates.isVisible())
    await secondDuplicates.getByRole("checkbox").check();
  await second.getByRole("button", { name: "حفظ كمسودة" }).click();
  await expect(second.getByText("حُفظت المسودة.")).toBeVisible();
  await axe(page);

  // Review, explicit confirmation, publish.
  await page.getByRole("button", { name: "مراجعة الدفعة والنشر" }).click();
  await expect(page.getByTestId("pi-review-row")).toHaveCount(2);
  const publish = page.getByRole("button", { name: "نشر الدفعة" });
  await expect(publish).toBeDisabled();
  await page.getByRole("checkbox", { name: /وأريد نشر 2 منتج/ }).check();
  await publish.click();
  await expect(page.getByText("نُشرت المنتجات (2)")).toBeVisible({
    timeout: 60_000,
  });
  await axe(page);

  // A retried publish (a double tap or a lost response) changes nothing.
  const [batch] = await withTestDb(
    (sql) => sql`select id from product_intake_batches`,
  );
  const retry = await page.request.post(
    `/admin/api/product-intake/batches/${batch!.id}/publish`,
    {
      data: { confirm: true },
      headers: { origin: ORIGIN, "sec-fetch-site": "same-origin" },
    },
  );
  expect(retry.ok()).toBe(true);
  expect((await retry.json()).results).toEqual([]);

  const rows = await withTestDb(
    (sql) => sql`
      select p.domain_id, p.name_ar, p.publication, p.price_agorot,
        (select count(*)::int from inventory_adjustments a
          join inventory_items i on i.id = a.inventory_item_id
          join product_variants v on v.id = i.variant_id
          where v.product_id = p.id) as adjustments,
        (select coalesce(sum(i.on_hand_milli), 0)::int from inventory_items i
          join product_variants v on v.id = i.variant_id
          where v.product_id = p.id) as on_hand
      from products p where p.domain_id like 'photo-%' order by p.price_agorot desc`,
  );
  expect(rows).toEqual([
    expect.objectContaining({
      name_ar: "منظف أرضيات بالخزامى",
      publication: "published",
      price_agorot: 1_250,
      adjustments: 1,
      on_hand: 5_000,
    }),
    expect.objectContaining({
      name_ar: RARE,
      publication: "published",
      price_agorot: 900,
      adjustments: 0,
    }),
  ]);

  // The storefront shows the new product.
  await page.goto(`/products/${rows[0]!.domain_id}`);
  await expect(
    page.getByRole("heading", { name: "منظف أرضيات بالخزامى" }),
  ).toBeVisible();
  expect(issues.consoleErrors).toEqual([]);
});

test("photo intake API refuses requests without a valid admin session", async ({
  request,
}) => {
  // No session cookie: the admin proxy sends the request to the login page.
  const anonymous = await request.get("/admin/api/product-intake/batches", {
    maxRedirects: 0,
  });
  expect(anonymous.status()).toBe(307);
  expect(anonymous.headers().location).toContain("/admin/login");
  // A forged cookie gets past the proxy but not the route guard.
  const forged = { cookie: "souq_admin_session=forged-token" };
  const write = await request.post("/admin/api/product-intake/batches", {
    headers: { ...forged, origin: ORIGIN, "sec-fetch-site": "same-origin" },
    maxRedirects: 0,
  });
  // Production names the cookie differently, so there the proxy already refuses it (login redirect).
  const refused = (response: typeof write) =>
    response.status() === 401 ||
    (response.status() === 307 &&
      (response.headers().location ?? "").includes("/admin/login"));
  expect(refused(write)).toBe(true);
  const read = await request.get("/admin/api/product-intake/batches", {
    headers: forged,
    maxRedirects: 0,
  });
  expect(refused(read)).toBe(true);
});
