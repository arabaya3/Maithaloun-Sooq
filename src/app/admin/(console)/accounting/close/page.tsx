import type { Metadata } from "next";
import { CheckCircle2, CircleDashed, XCircle } from "lucide-react";
import { redirect } from "next/navigation";
import { connection } from "next/server";

import {
  closeYearAction,
  reopenYearAction,
} from "@/features/accounting/application/accounting-actions";
import { Flash } from "@/features/accounting/ui/accounting-ui";
import { accountingService } from "@/features/admin/application/admin-services";
import { requireAdminSession } from "@/features/admin/auth/admin-session";
import { can } from "@/features/admin/domain/permissions";
import { Money, PageHeader } from "@/features/admin/ui/kit";
import { todayInStoreZone } from "@/shared/lib/store-time";

export const metadata: Metadata = { title: "إقفال السنة" };

function Check({
  ok,
  children,
}: {
  ok: boolean | null;
  children: React.ReactNode;
}) {
  const Icon = ok === null ? CircleDashed : ok ? CheckCircle2 : XCircle;
  return (
    <li className="admin-line">
      <Icon size={18} aria-hidden="true" />
      <span className="admin-line-main">
        {children}
        <span className="sr-only">{ok ? " (تم)" : " (لم يتم)"}</span>
      </span>
    </li>
  );
}

export default async function ClosePage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string; ok?: string; error?: string }>;
}) {
  await connection();
  const actor = await requireAdminSession();
  if (!can(actor, "accounting.view")) redirect("/admin");
  const params = await searchParams;
  const today = todayInStoreZone();
  const thisYear = Number(today.slice(0, 4));
  // Default to the year that most recently ended, or this one on its last day.
  const fallback = today.endsWith("-12-31") ? thisYear : thisYear - 1;
  const year =
    Number(params.year) >= 2000 && Number(params.year) <= thisYear
      ? Number(params.year)
      : fallback;
  const checklist = await accountingService.closeChecklist(actor, year);
  const ready =
    checklist.yearEnded && checklist.pending === 0 && checklist.trialBalanced;
  const canClose = can(actor, "accounting.close");

  return (
    <main className="admin-page">
      <PageHeader
        title={`إقفال سنة ${year}`}
        lede="ثلاث خطوات: تحقّق، ثم يُنقل ربح السنة إلى حقوق المالك، ثم تُقفل السنة."
        back={{ href: "/admin/accounting", label: "المحاسبة" }}
      />
      <nav className="admin-tabs" aria-label="السنة">
        {[thisYear - 2, thisYear - 1, thisYear].map((item) => (
          <a
            key={item}
            href={`/admin/accounting/close?year=${item}`}
            className={item === year ? "admin-tab is-active" : "admin-tab"}
            aria-current={item === year ? "page" : undefined}
          >
            <bdi dir="ltr">{item}</bdi>
          </a>
        ))}
      </nav>
      <Flash ok={params.ok} error={params.error} />

      {checklist.closed ? (
        <section className="admin-panel" aria-label="السنة مقفلة">
          <h2>سنة {year} مقفلة</h2>
          <p>
            الدفاتر مقفلة حتى <bdi dir="ltr">{checklist.lockDate}</bdi>. لا يمكن
            تسجيل أي شيء بتاريخ قبله.
          </p>
          {canClose ? (
            <form action={reopenYearAction} className="admin-form">
              <input type="hidden" name="year" value={year} />
              <label>
                سبب إعادة الفتح (يُحفظ في سجل التدقيق)
                <input name="reason" required minLength={3} maxLength={200} />
              </label>
              <button type="submit" className="admin-btn admin-btn-danger">
                إعادة فتح السنة
              </button>
            </form>
          ) : null}
        </section>
      ) : (
        <ol className="admin-accounting-steps">
          <li className="admin-panel">
            <h2>الخطوة الأولى: التحقق</h2>
            <ul className="admin-line-list">
              <Check ok={checklist.yearEnded}>
                {checklist.yearEnded
                  ? "انتهت السنة."
                  : `السنة لم تنتهِ بعد (تنتهي في ${year}-12-31).`}
              </Check>
              <Check ok={checklist.pending === 0}>
                {checklist.pending === 0
                  ? "كل العمليات مرحّلة."
                  : `${checklist.pending} عملية لم تُرحَّل بعد.`}
              </Check>
              <Check ok={checklist.trialBalanced}>ميزان المراجعة متوازن.</Check>
              <Check ok={checklist.stockCountPosted ? true : null}>
                {checklist.stockCountPosted ? (
                  <>
                    سُجّل جرد للمخزون في{" "}
                    <bdi dir="ltr">{checklist.lastCountDate}</bdi>.
                  </>
                ) : (
                  "لم نجد تصحيح جرد في آخر شهر من السنة. عُدّ البضاعة وصحّح الكميات من المخزون، أو أكّد أدناه أنك جردت."
                )}
              </Check>
            </ul>
          </li>
          <li className="admin-panel">
            <h2>الخطوة الثانية: ربح السنة</h2>
            <p>
              {checklist.netProfitAgorot >= 0 ? "ربح" : "خسارة"} سنة {year}:{" "}
              <strong>
                <Money agorot={checklist.netProfitAgorot} />
              </strong>
              . عند الإقفال يُصفَّر كل حساب إيراد ومصروف ويُنقل الصافي إلى
              «الأرباح المحتجزة». أرصدة الصندوق والمخزون والزبائن والموردين
              تنتقل كما هي إلى السنة الجديدة.
            </p>
          </li>
          <li className="admin-panel">
            <h2>الخطوة الثالثة: الإقفال</h2>
            {canClose ? (
              <form action={closeYearAction} className="admin-form">
                <input type="hidden" name="year" value={year} />
                {checklist.stockCountPosted ? null : (
                  <label className="admin-accounting-check">
                    <input type="checkbox" name="stockCountConfirmed" />
                    جردت المخزون وسجلت كل الفروقات
                  </label>
                )}
                <label className="admin-accounting-check">
                  <input type="checkbox" name="confirm" required />
                  أفهم أنه لن يمكن تسجيل شيء بتاريخ {year} بعد الإقفال
                </label>
                <button
                  type="submit"
                  className="admin-btn admin-btn-primary"
                  disabled={!ready}
                >
                  أقفل سنة {year}
                </button>
              </form>
            ) : (
              <p className="admin-muted">الإقفال للمالك فقط.</p>
            )}
          </li>
        </ol>
      )}
    </main>
  );
}
