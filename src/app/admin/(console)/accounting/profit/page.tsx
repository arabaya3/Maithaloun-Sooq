import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";

import { accountingService } from "@/features/admin/application/admin-services";
import { requireAdminSession } from "@/features/admin/auth/admin-session";
import { can } from "@/features/admin/domain/permissions";
import { PageHeader } from "@/features/admin/ui/kit";
import { resolveAccountingPeriod } from "@/features/accounting/domain/period";
import {
  AmountSection,
  ExportLink,
  PeriodLede,
  PeriodPicker,
  periodQuery,
  TotalLine,
} from "@/features/accounting/ui/accounting-ui";
import { todayInStoreZone } from "@/shared/lib/store-time";

export const metadata: Metadata = { title: "الأرباح والخسائر" };

export default async function ProfitPage({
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
  const pnl = await accountingService.incomeStatement(actor, period);
  return (
    <main className="admin-page">
      <PageHeader
        title="الأرباح والخسائر"
        lede={<PeriodLede period={period} />}
        back={{ href: "/admin/accounting", label: "المحاسبة" }}
        actions={
          <ExportLink
            href={`/admin/api/accounting/export?report=profit&${periodQuery(preset, period)}`}
          />
        }
      />
      <PeriodPicker
        path="/admin/accounting/profit"
        preset={preset}
        period={period}
      />
      <AmountSection
        title="الإيرادات"
        rows={pnl.revenue}
        totalLabel="صافي الإيرادات"
        totalAgorot={pnl.netRevenueAgorot}
      />
      <AmountSection
        title="تكلفة البضاعة"
        rows={pnl.costOfSales}
        totalLabel="مجموع التكلفة"
        totalAgorot={pnl.costOfSalesAgorot}
      />
      <section className="admin-panel" aria-label="الربح الإجمالي">
        <TotalLine
          label="الربح الإجمالي (الإيرادات ناقص التكلفة)"
          agorot={pnl.grossProfitAgorot}
        />
      </section>
      <AmountSection
        title="المصاريف"
        rows={pnl.expenses}
        totalLabel="مجموع المصاريف"
        totalAgorot={pnl.expensesAgorot}
        empty="لم تُسجَّل مصاريف في هذه الفترة."
      />
      <section className="admin-panel" aria-label="صافي الربح">
        <TotalLine
          label={pnl.netProfitAgorot >= 0 ? "صافي الربح" : "صافي الخسارة"}
          agorot={pnl.netProfitAgorot}
        />
      </section>
    </main>
  );
}
