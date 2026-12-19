import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { connection } from "next/server";

import { requireAdminSession } from "@/features/admin/auth/admin-session";
import { can } from "@/features/admin/domain/permissions";
import { PhotoIntake } from "@/features/admin/ui/photo-intake";

export const metadata: Metadata = { title: "أضف منتجات بالصور" };

export default async function AdminPhotoIntakePage() {
  await connection();
  const actor = await requireAdminSession();
  const allowed = can(actor, "settings.manage") && can(actor, "stock.adjust");
  return (
    <main className="admin-page admin-page--narrow sp-page">
      <header className="admin-workspace-header">
        <Link
          href="/admin/products"
          prefetch={false}
          className="admin-back-link"
        >
          <ArrowRight size={16} aria-hidden="true" />
          العودة إلى المنتجات
        </Link>
        <h1>أضف منتجات بالصور</h1>
        <p className="sp-muted">
          صوّري المنتجات، راجعي البيانات المقترحة وسعر السوق، اكتبي التكلفة
          والكمية، ثم انشري الدفعة.
        </p>
      </header>
      {allowed ? (
        <PhotoIntake />
      ) : (
        <p className="sp-note" data-tone="warning">
          إضافة المنتجات للمالك فقط.
        </p>
      )}
    </main>
  );
}
