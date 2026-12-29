import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";

import { accountingService } from "@/features/admin/application/admin-services";
import { requireAdminSession } from "@/features/admin/auth/admin-session";
import { can } from "@/features/admin/domain/permissions";
import { Money, PageHeader } from "@/features/admin/ui/kit";
import { resolveAccountingPeriod } from "@/features/accounting/domain/period";
import {
  BalanceNote,
  ExportLink,
  PeriodLede,
  PeriodPicker,
  periodQuery,
} from "@/features/accounting/ui/accounting-ui";
import { todayInStoreZone } from "@/shared/lib/store-time";

export const metadata: Metadata = { title: "ميزان المراجعة" };

export default async function TrialBalancePage({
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
  const trial = await accountingService.trialBalance(actor, period);
  const q = periodQuery(preset, period);
  return (
    <main className="admin-page">
      <PageHeader
        title="ميزان المراجعة"
        lede={<PeriodLede period={period} />}
        back={{ href: "/admin/accounting", label: "المحاسبة" }}
        actions={
          <ExportLink href={`/admin/api/accounting/export?report=trial&${q}`} />
        }
      />
      <PeriodPicker
        path="/admin/accounting/trial-balance"
        preset={preset}
        period={period}
      />
      <BalanceNote ok={trial.balanced}>
        {trial.balanced ? "المدين يساوي الدائن." : "المدين لا يساوي الدائن."}
      </BalanceNote>
      <section className="admin-panel" aria-label="الحسابات">
        <div className="admin-table-wrap">
          <table className="admin-data-table admin-accounting-table">
            <thead>
              <tr>
                <th scope="col">الحساب</th>
                <th scope="col" className="admin-accounting-wide">
                  مدين في الفترة
                </th>
                <th scope="col" className="admin-accounting-wide">
                  دائن في الفترة
                </th>
                <th scope="col">الرصيد</th>
              </tr>
            </thead>
            <tbody>
              {trial.rows.map((row) => {
                const balance =
                  row.closingDebitAgorot - row.closingCreditAgorot;
                return (
                  <tr key={row.account.id}>
                    <th scope="row">
                      <a
                        href={`/admin/accounting/ledger?account=${row.account.id}&${q}`}
                      >
                        {row.account.nameAr}
                      </a>
                    </th>
                    <td className="admin-accounting-wide">
                      <Money agorot={row.periodDebitAgorot} />
                    </td>
                    <td className="admin-accounting-wide">
                      <Money agorot={row.periodCreditAgorot} />
                    </td>
                    <td>
                      <Money agorot={Math.abs(balance)} />{" "}
                      {balance > 0 ? "مدين" : balance < 0 ? "دائن" : ""}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">المجموع</th>
                <td className="admin-accounting-wide">
                  <Money agorot={trial.totals.periodDebitAgorot} />
                </td>
                <td className="admin-accounting-wide">
                  <Money agorot={trial.totals.periodCreditAgorot} />
                </td>
                <td className="admin-num">
                  {trial.balanced ? "متوازن" : "غير متوازن"}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>
    </main>
  );
}
