import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";

import { accountingService } from "@/features/admin/application/admin-services";
import { requireAdminSession } from "@/features/admin/auth/admin-session";
import { can } from "@/features/admin/domain/permissions";
import { Money, PageHeader } from "@/features/admin/ui/kit";
import { resolveAccountingPeriod } from "@/features/accounting/domain/period";
import {
  AmountSection,
  BalanceNote,
  ExportLink,
  PeriodPicker,
  periodQuery,
  TotalLine,
} from "@/features/accounting/ui/accounting-ui";
import { todayInStoreZone } from "@/shared/lib/store-time";

export const metadata: Metadata = { title: "الميزانية" };

export default async function BalanceSheetPage({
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
  const today = todayInStoreZone();
  const asOf = period.to > today ? today : period.to;
  const sheet = await accountingService.balanceSheet(actor, asOf);
  return (
    <main className="admin-page">
      <PageHeader
        title="الميزانية"
        lede={
          <>
            ما يملكه المحل وما عليه في <bdi dir="ltr">{asOf}</bdi>
          </>
        }
        back={{ href: "/admin/accounting", label: "المحاسبة" }}
        actions={
          <ExportLink
            href={`/admin/api/accounting/export?report=balance&${periodQuery(preset, period)}`}
          />
        }
      />
      <PeriodPicker
        path="/admin/accounting/balance-sheet"
        preset={preset}
        period={period}
      />
      <AmountSection
        title="ما يملكه المحل"
        rows={sheet.assets}
        totalLabel="مجموع الأصول"
        totalAgorot={sheet.assetsAgorot}
      />
      <AmountSection
        title="ما على المحل"
        rows={sheet.liabilities}
        totalLabel="مجموع الالتزامات"
        totalAgorot={sheet.liabilitiesAgorot}
        empty="لا التزامات."
      />
      <section className="admin-panel" aria-label="حقوق المالك">
        <h2>حقوق المالك</h2>
        <ul className="admin-line-list">
          {sheet.equity.map((row) => (
            <li key={row.account.id} className="admin-line">
              <span className="admin-line-main">{row.account.nameAr}</span>
              <span className="admin-line-side">
                <Money agorot={row.amountAgorot} />
              </span>
            </li>
          ))}
          <li className="admin-line">
            <span className="admin-line-main">ربح غير مُقفل بعد</span>
            <span className="admin-line-side">
              <Money agorot={sheet.unclosedProfitAgorot} />
            </span>
          </li>
        </ul>
        <TotalLine label="مجموع حقوق المالك" agorot={sheet.equityAgorot} />
      </section>
      <BalanceNote ok={sheet.balanced}>
        {sheet.balanced
          ? "الميزانية متوازنة: الأصول = الالتزامات + حقوق المالك."
          : "الميزانية غير متوازنة. افتح «جرد الحسابات» وتواصل مع الدعم."}
      </BalanceNote>
    </main>
  );
}
