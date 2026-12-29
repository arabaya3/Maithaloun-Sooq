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

export const metadata: Metadata = { title: "كشف حساب" };

function parseParty(value: string | undefined) {
  const [type, id] = (value ?? "").split(":");
  return (type === "customer" || type === "supplier") && id
    ? ({ type, id } as const)
    : null;
}

export default async function StatementPage({
  searchParams,
}: {
  searchParams: Promise<{
    period?: string;
    from?: string;
    to?: string;
    party?: string;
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
  const parties = await accountingService.parties(actor);
  const party = parseParty(params.party);
  const statement = party
    ? await accountingService
        .partyStatement(actor, party, period)
        .catch(() => null)
    : null;
  const partyKey = party ? `${party.type}:${party.id}` : "";
  return (
    <main className="admin-page">
      <PageHeader
        title={statement ? `كشف حساب ${statement.name}` : "كشف حساب"}
        lede={<PeriodLede period={period} />}
        back={{ href: "/admin/accounting", label: "المحاسبة" }}
        actions={
          statement ? (
            <ExportLink
              href={`/admin/api/accounting/export?report=statement&party=${partyKey}&${periodQuery(preset, period)}`}
            />
          ) : null
        }
      />
      <form
        className="admin-form admin-inline-form"
        action="/admin/accounting/statement"
      >
        <input type="hidden" name="period" value={preset} />
        {preset === "custom" ? (
          <>
            <input type="hidden" name="from" value={period.from} />
            <input type="hidden" name="to" value={period.to} />
          </>
        ) : null}
        <label>
          الزبون أو المورد
          <select name="party" defaultValue={partyKey} required>
            <option value="" disabled>
              اختر
            </option>
            <optgroup label="الزبائن">
              {parties
                .filter((p) => p.type === "customer")
                .map((p) => (
                  <option key={p.id} value={`customer:${p.id}`}>
                    {p.name}
                  </option>
                ))}
            </optgroup>
            <optgroup label="الموردون">
              {parties
                .filter((p) => p.type === "supplier")
                .map((p) => (
                  <option key={p.id} value={`supplier:${p.id}`}>
                    {p.name}
                  </option>
                ))}
            </optgroup>
          </select>
        </label>
        <button type="submit" className="admin-btn admin-btn-primary">
          عرض الكشف
        </button>
      </form>
      {statement ? (
        <>
          <PeriodPicker
            path="/admin/accounting/statement"
            preset={preset}
            period={period}
            keep={{ party: partyKey }}
          />
          <LedgerTable
            ledger={statement.ledger}
            balanceLabel={party?.type === "customer" ? "عليه" : "له"}
          />
        </>
      ) : (
        <p className="admin-empty">اختر زبوناً أو مورداً لعرض كشف حسابه.</p>
      )}
    </main>
  );
}
