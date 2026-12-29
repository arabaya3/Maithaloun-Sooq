import type { Metadata } from "next";
import { connection } from "next/server";

import {
  customerService,
  inventoryService,
  sellingUnitService,
} from "@/features/admin/application/admin-services";
import { requireAdminSession } from "@/features/admin/auth/admin-session";
import { assertPermission } from "@/features/admin/domain/permissions";
import { PageHeader } from "@/features/admin/ui/kit";
import { formatQuantity } from "@/features/inventory/domain/quantity";
import { PhotoSale } from "@/features/sales/ui/photo-sale";
import { formatIls } from "@/shared/lib/format-currency";

export const metadata: Metadata = { title: "بيع بالصورة" };

export default async function PhotoSalePage() {
  await connection();
  const actor = await requireAdminSession();
  assertPermission(actor, "sales.record");
  const [stock, customers, sellingUnits] = await Promise.all([
    inventoryService.listStock(actor),
    customerService.list(actor),
    sellingUnitService.activeByVariant(),
  ]);

  return (
    <main className="admin-page admin-page--narrow">
      <PageHeader
        title="بيع بالصورة"
        lede="صوّري المنتجات، راجعي القائمة، ثم أكّدي. يُخصم من المخزون بعد تأكيدك فقط."
        back={{ href: "/admin/sales", label: "المبيعات" }}
      />
      <PhotoSale
        variants={stock.map((item) => ({
          variantId: item.variantId,
          name: item.name,
          variantLabel: item.variantLabel,
          sku: item.sku,
          barcode: item.barcode,
          priceAgorot: item.salePriceAgorot,
          sellingUnits: sellingUnits.get(item.variantId) ?? [],
          hint: `${formatIls(item.salePriceAgorot)} · ${
            item.tracked
              ? `المتوفر ${formatQuantity(item.availableMilli)}`
              : "بدون تتبّع مخزون"
          }`,
        }))}
        customers={customers}
      />
    </main>
  );
}
