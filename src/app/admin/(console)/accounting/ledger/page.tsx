import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";

import { accountingService } from "@/features/admin/application/admin-services";
import { requireAdminSession } from "@/features/admin/auth/admin-session";
import { can } from "@/features/admin/domain/permissions";
import { PageHeader } from "@/features/admin/ui/kit";
import { resolveAccountingPeriod } from "@/features/accounting/domain/period";
import {
  ExportLink,
  PeriodLede,
  PeriodPicker,
  periodQuery,
} from "@/features/accounting/ui/accounting-ui";
import { LedgerTable } from "@/features/accounting/ui/ledger-table";
import { todayInStoreZone } from "@/shared/lib/store-time";

export const metadata: Metadata = { title: "حركة حساب" };

export default async function LedgerPage({
  searchParams,
}: {
  searchParams: Promise<{
    period?: string;
    from?: string;
    to?: string;
    account?: string;
  }>;
}) {
  await connection();
  const actor = await requireAdminSession();
  if (!can(actor, "accounting.view")) redirect("/admin");
  const params = await searchParams;
  const { preset, period } = resolveAccountingPeriod(
    params,
    todayInStoreZone(),
  );
  const accounts = await accountingService.listAccounts(actor);
  const chosen =
    accounts.find((a) => a.id === params.account || a.key === params.account) ??
    accounts[0]!;
  const { ledger } = await accountingService.accountLedger(
    actor,
    chosen.id,
    period,
  );
  return (
    <main className="admin-page">
      <PageHeader
        title={
          chosen.key === "cash" ? "حركة الصندوق" : `حركة حساب ${chosen.nameAr}`
        }
        lede={<PeriodLede period={period} />}
        back={{ href: "/admin/accounting", label: "المحاسبة" }}
        actions={
          <ExportLink
            href={`/admin/api/accounting/export?report=ledger&account=${chosen.id}&${periodQuery(preset, period)}`}
          />
        }
      />
      <form
        className="admin-form admin-inline-form"
        action="/admin/accounting/ledger"
      >
        <input type="hidden" name="period" value={preset} />
        {preset === "custom" ? (
          <>
            <input type="hidden" name="from" value={period.from} />
            <input type="hidden" name="to" value={period.to} />
          </>
        ) : null}
        <label>
          الحساب
          <select name="account" defaultValue={chosen.id}>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.nameAr}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="admin-btn admin-btn-secondary">
          عرض
        </button>
      </form>
      <PeriodPicker
        path="/admin/accounting/ledger"
        preset={preset}
        period={period}
        keep={{ account: chosen.id }}
      />
      <LedgerTable ledger={ledger} />
    </main>
  );
}
