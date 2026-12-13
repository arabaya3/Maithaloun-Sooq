import { beforeEach, describe, expect, it, vi } from "vitest";

const revalidatePathMock = vi.fn();
const setPublicationMock = vi.fn();

vi.mock("next/cache", () => ({
  revalidatePath: (path: string, type?: string) => revalidatePathMock(path, type),
}));
vi.mock("@/features/admin/auth/admin-session", () => ({
  requireTrustedAdminMutation: vi.fn(async () => ({ id: "admin" })),
}));
vi.mock("@/server/storage/product-images", () => ({
  getProductImageStore: vi.fn(),
}));
vi.mock("./admin-services", () => ({
  adminCatalogService: {},
  catalogAuthoringService: { setPublication: setPublicationMock },
  inventoryService: {},
  productOptionsService: {},
}));

const { setSimplePublicationAction } = await import("./simple-product-actions");

beforeEach(() => {
  revalidatePathMock.mockClear();
  setPublicationMock.mockReset();
});

describe("publishing a product from the admin", () => {
  it("purges every cached storefront page, in both languages, so the product shows on the next request", async () => {
    setPublicationMock.mockResolvedValue(undefined);
    await expect(
      setSimplePublicationAction({ productId: "new-soap", publish: true }),
    ).resolves.toEqual({ ok: true });
    expect(setPublicationMock).toHaveBeenCalledOnce();
    // "/" with "layout" invalidates everything under the root layout: /, /en and every product page.
    expect(revalidatePathMock).toHaveBeenCalledWith("/", "layout");
  });

  it("leaves the cache alone when publishing is refused", async () => {
    setPublicationMock.mockRejectedValue(new Error("not publishable"));
    const result = await setSimplePublicationAction({ productId: "new-soap", publish: true });
    expect(result.ok).toBe(false);
    expect(revalidatePathMock).not.toHaveBeenCalled();
  });
});
