import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import {
  BookOpen,
  ClipboardCheck,
  FileSpreadsheet,
  Landmark,
  Lock,
  Scale,
  ScrollText,
  Settings,
  TrendingUp,
  Users,
  Wallet,
} from "lucide-react";

import { accountingService } from "@/features/admin/application/admin-services";
import { requireAdminSession } from "@/features/admin/auth/admin-session";
import { can } from "@/features/admin/domain/permissions";
import { Money, PageHeader } from "@/features/admin/ui/kit";
import { resolveAccountingPeriod } from "@/features/accounting/domain/period";
import {
  PeriodLede,
  PeriodPicker,
  periodQuery,
} from "@/features/accounting/ui/accounting-ui";
import { todayInStoreZone } from "@/shared/lib/store-time";

export const metadata: Metadata = { title: "المحاسبة" };

export default async function AccountingPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; from?: string; to?: string }>;
}) {
  await connection();
  const actor = await requireAdminSession();
  if (!can(actor, "accounting.view")) redirect("/admin");
  const { preset, period } = resolveAccountingPeriod(
    await searchParams,
    todayInStoreZone(),
  );
  const overview = await accountingService.overview(actor, period);
  const q = periodQuery(preset, period);

  const actions = [
    {
      href: "/admin/accounting/cash",
      label: "سجّل مصروف أو حركة صندوق",
      Icon: Wallet,
    },
    {
      href: `/admin/accounting/profit?${q}`,
      label: "الأرباح والخسائر",
      Icon: TrendingUp,
    },
    {
      href: `/admin/accounting/balance-sheet?${q}`,
      label: "الميزانية",
      Icon: Landmark,
    },
    {
      href: `/admin/accounting/statement?${q}`,
      label: "كشف حساب زبون أو مورد",
      Icon: Users,
    },
    {
      href: `/admin/accounting/ledger?account=cash&${q}`,
      label: "حركة الصندوق",
      Icon: BookOpen,
    },
    {
      href: "/admin/accounting/reconcile",
      label: "جرد الحسابات",
      Icon: ClipboardCheck,
    },
    {
      href: `/admin/accounting/trial-balance?${q}`,
      label: "ميزان المراجعة",
      Icon: Scale,
    },
    {
      href: `/admin/accounting/journal?${q}`,
      label: "دفتر اليومية",
      Icon: ScrollText,
    },
    { href: "/admin/accounting/close", label: "إقفال السنة", Icon: Lock },
    {
      href: "/admin/accounting/settings",
      label: "بنود المصاريف والضريبة",
      Icon: Settings,
    },
  ];

  return (
    <main className="admin-page">
      <PageHeader title="المحاسبة" lede={<PeriodLede period={period} />} />
      <PeriodPicker path="/admin/accounting" preset={preset} period={period} />

      <section className="admin-panel" aria-labelledby="accounting-now">
        <h2 id="accounting-now">الوضع الآن</h2>
        <dl className="admin-figures">
          <div>
            <dt>في الصندوق</dt>
            <dd>
              <Money agorot={overview.cashAgorot} />
            </dd>
          </div>
          <div>
            <dt>
              {overview.profit.netProfitAgorot >= 0
                ? "ربح الفترة"
                : "خسارة الفترة"}
            </dt>
            <dd>
              <Money agorot={overview.profit.netProfitAgorot} />
            </dd>
          </div>
          <div>
            <dt>لك عند الزبائن</dt>
            <dd>
              <Money agorot={overview.receivablesAgorot} />
            </dd>
          </div>
          <div>
            <dt>عليك للموردين</dt>
            <dd>
              <Money agorot={overview.payablesAgorot} />
            </dd>
          </div>
          <div>
            <dt>قيمة المخزون بالتكلفة</dt>
            <dd>
              <Money agorot={overview.inventoryAgorot} />
            </dd>
          </div>
          {overview.bankAgorot ? (
            <div>
              <dt>في البنك</dt>
              <dd>
                <Money agorot={overview.bankAgorot} />
              </dd>
            </div>
          ) : null}
        </dl>
        <p className="admin-muted">
          كل بيع وشراء ودفعة وتعديل مخزون وطلب مُسلَّم يُرحَّل إلى الدفاتر
          تلقائياً.
          {overview.pending
            ? ` ينتظر الترحيل الآن: ${overview.pending}.`
            : " لا يوجد شيء غير مرحّل."}
          {overview.settings.lockDate ? (
            <>
              {" "}
              الدفاتر مقفلة حتى{" "}
              <bdi dir="ltr">{overview.settings.lockDate}</bdi>.
            </>
          ) : null}
        </p>
      </section>

      <nav className="admin-action-grid" aria-label="المحاسبة">
        {actions.map((action) => (
          <Link key={action.href} href={action.href} prefetch={false}>
            <action.Icon size={22} aria-hidden="true" />
            <span>{action.label}</span>
          </Link>
        ))}
        <a href={`/admin/api/accounting/export?report=journal&${q}`} download>
          <FileSpreadsheet size={22} aria-hidden="true" />
          <span>تنزيل اليومية Excel</span>
        </a>
      </nav>
    </main>
  );
}
