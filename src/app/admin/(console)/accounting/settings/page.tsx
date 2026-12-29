import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";

import {
  addExpenseCategoryAction,
  updateVatAction,
} from "@/features/accounting/application/accounting-actions";
import { Flash } from "@/features/accounting/ui/accounting-ui";
import { accountingService } from "@/features/admin/application/admin-services";
import { requireAdminSession } from "@/features/admin/auth/admin-session";
import { can } from "@/features/admin/domain/permissions";
import { PageHeader } from "@/features/admin/ui/kit";
import { todayInStoreZone } from "@/shared/lib/store-time";

export const metadata: Metadata = { title: "إعدادات المحاسبة" };

export default async function AccountingSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  await connection();
  const actor = await requireAdminSession();
  if (!can(actor, "accounting.view")) redirect("/admin");
  const params = await searchParams;
  const [settings, categories] = await Promise.all([
    accountingService.getSettings(actor),
    accountingService.expenseCategories(actor),
  ]);
  const canEdit = can(actor, "accounting.close");
  return (
    <main className="admin-page">
      <PageHeader
        title="بنود المصاريف والضريبة"
        back={{ href: "/admin/accounting", label: "المحاسبة" }}
      />
      <Flash ok={params.ok} error={params.error} />

      <section className="admin-panel" aria-labelledby="expense-categories">
        <h2 id="expense-categories">بنود المصاريف</h2>
        <ul className="admin-line-list">
          {categories.map((category) => (
            <li key={category.id} className="admin-line">
              <span className="admin-line-main">{category.nameAr}</span>
            </li>
          ))}
        </ul>
        {can(actor, "accounting.record") ? (
          <form
            action={addExpenseCategoryAction}
            className="admin-form admin-inline-form"
          >
            <label>
              بند جديد
              <input
                name="name"
                required
                minLength={2}
                maxLength={60}
                placeholder="مثلاً: صيانة"
              />
            </label>
            <button type="submit" className="admin-btn admin-btn-secondary">
              أضف
            </button>
          </form>
        ) : null}
      </section>

      <section className="admin-panel" aria-labelledby="vat">
        <h2 id="vat">ضريبة القيمة المضافة</h2>
        <p>
          {settings.vat.enabled ? (
            <>
              مفعّلة بنسبة {settings.vat.rateBasisPoints / 100}% من{" "}
              <bdi dir="ltr">{settings.vat.from}</bdi>: تُفصل الضريبة من الأسعار
              (شاملة الضريبة) وتظهر في حساب «ضريبة المبيعات المستحقة».
            </>
          ) : (
            "غير مفعّلة. فعّلها فقط إن كان المحل مسجّلاً في ضريبة القيمة المضافة (16%). لا تتغير القيود المرحّلة من قبل."
          )}
        </p>
        {canEdit ? (
          <form action={updateVatAction} className="admin-form">
            <label className="admin-accounting-check">
              <input
                type="checkbox"
                name="vatEnabled"
                defaultChecked={settings.vat.enabled}
              />
              المحل مسجّل في الضريبة
            </label>
            <label>
              تُحسب الضريبة على المستندات من تاريخ
              <input
                type="date"
                name="vatFrom"
                defaultValue={settings.vat.from ?? todayInStoreZone()}
              />
            </label>
            <button type="submit" className="admin-btn admin-btn-secondary">
              احفظ
            </button>
          </form>
        ) : null}
      </section>
    </main>
  );
}
